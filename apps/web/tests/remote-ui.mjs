// The paired browser's presentation over a synthetic host. No native profile or live relay.
// Chromium and WebKit, or the engines named: node tests/remote-ui.mjs firefox
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import AxeBuilder, { settled as atRest } from "../../desktop/scripts/audit.mjs";
import { chromium, firefox, webkit } from "../../desktop/scripts/engines.mjs";
import { fewAtOnce } from "../../desktop/scripts/lanes.mjs";
import { freePort } from "../../desktop/scripts/preview-server.mjs";
import { CHOICES, REQUESTS } from "../../desktop/src/dev/requests.ts";
import { back, installed, notifications, question, unreachable } from "./remote-offers.mjs";

const web = fileURLToPath(new URL("../", import.meta.url));
const out = fileURLToPath(new URL("../../../target/remote-chat-browser/", import.meta.url));
await mkdir(out, { recursive: true });
const engines = { chromium, webkit, firefox };
const asked = process.argv.length > 2 ? process.argv.slice(2) : ["chromium", "webkit"];
for (const name of asked) assert.ok(engines[name], `There is no engine ${name}`);
const icons = fileURLToPath(new URL("../../desktop/src-tauri/icons/", import.meta.url));
/**
 * Pictures to add, as bytes. By its path WebKit on Windows refuses one whose time is a whole second,
 * as in an unpacked archive: it rounds the time anew at each look and finds the file changed.
 */
const pictures = (names) =>
  Promise.all(
    names.map(async (name) => ({
      name,
      mimeType: "image/png",
      buffer: await readFile(join(icons, name)),
    })),
  );
const host = "127.0.0.1";
const port = String(await freePort());
const base = `http://${host}:${port}/`;
// React Router's development plugins can keep Node alive after Vite closes. Give the
// fixture its own process, like the desktop suite, and stop only that process on exit.
const require = createRequire(import.meta.url);
const vite = join(dirname(require.resolve("vite/package.json")), "bin/vite.js");
const serve = () =>
  spawn(process.execPath, [vite, "--host", host, "--port", port, "--strictPort"], {
    cwd: web,
    windowsHide: true,
    stdio: ["ignore", "inherit", "inherit"],
  });
let server = serve();

/**
 * The colour of one dot of a page's picture, as its styles write one. On a busy computer WebKit now
 * and then hands over a picture with nothing in it, and is asked once more.
 */
async function dot(page, x, y) {
  const parts = [];
  for (let turn = 0; parts.length === 0; turn += 1) {
    assert.ok(turn < 5, "five pictures of a page have nothing in them");
    const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
    for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12)
      if (png.toString("latin1", at + 4, at + 8) === "IDAT")
        parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  // The one row there is: how it was packed, then red, green and blue.
  const [, red, green, blue] = inflateSync(Buffer.concat(parts));
  return `rgb(${red}, ${green}, ${blue})`;
}

/**
 * What an iPhone's Safari shows behind its bars. It looks for a fixed box at the middle of the
 * window's upper and lower edge, and one that fills the window keeps the colour it first had, which
 * left a dark computer's page between two white bars; with none it shows the page's own ground. So
 * there is none, the ground is what the screen in front stands on (the window, and for a chat the
 * pane's layer), up to both edges, and a browser that asks the page for its bars' colour gets the
 * same. What waits outside the window shows under its clock, so nothing there is drawn.
 */
async function barsBlend(page, what, layer = "--g-window") {
  const seen = await page.evaluate((layer) => {
    const held = (y) => {
      for (let box = document.elementFromPoint(innerWidth / 2, y); box; box = box.parentElement) {
        const { position, zIndex } = getComputedStyle(box);
        const across = box.getBoundingClientRect().width >= innerWidth * 0.9;
        if (/fixed|sticky/.test(position) && across && !(Number(zIndex) < 0))
          return [box.className];
      }
      return [];
    };
    const probe = document.body.appendChild(document.createElement("i"));
    const asked = [...document.querySelectorAll('meta[name="theme-color"]')].map((tag) => {
      probe.style.color = tag.content;
      return getComputedStyle(probe).color;
    });
    probe.style.color = `var(${layer})`;
    const ground = getComputedStyle(probe).color;
    probe.remove();
    const outside = [...document.querySelectorAll("body *")].filter((node) => {
      const { position, opacity, visibility } = getComputedStyle(node);
      if (position !== "fixed" || opacity === "0" || visibility === "hidden") return false;
      const { top, bottom, height } = node.getBoundingClientRect();
      return height > 0 && (bottom <= 0 || top >= innerHeight);
    });
    return {
      fixed: [...held(4), ...held(innerHeight - 4)],
      outside: outside.map((node) => node.className),
      ground,
      root: getComputedStyle(document.documentElement).backgroundColor,
      body: getComputedStyle(document.body).backgroundColor,
      asked,
      width: innerWidth,
      height: innerHeight,
    };
  }, layer);
  const { fixed, outside, body, root, ground, asked, width, height } = seen;
  assert.deepEqual(fixed, [], `${what}: Safari colours its bars by a fixed box`);
  assert.deepEqual(outside, [], `${what}: it shows through Safari's bars`);
  assert.equal(root, ground, `${what}: its ground`);
  assert.deepEqual([body, ...asked], Array(asked.length + 1).fill(root), `${what}: the bars`);
  // Under the message box the last of its shadow is left at the edge, a few parts in 255.
  const parts = (colour) => colour.match(/\d+/g).map(Number);
  for (const y of [1, height - 2]) {
    const drawn = await dot(page, width / 2, y);
    const off = Math.max(...parts(drawn).map((part, at) => Math.abs(part - parts(root)[at])));
    assert.ok(off <= 5, `${what}: ${drawn} at ${y}, and the bars are ${root}`);
  }
}

/**
 * Closes a check's window. A busy Firefox now and then cannot, because its session store has lost
 * sight of it (`_maybeDontRestoreTabs`). That says nothing about the page, and the browser closes
 * right after.
 */
async function close(window) {
  await window.close().catch((error) => {
    if (!/_maybeDontRestoreTabs/.test(error.message)) throw error;
  });
}

async function inspect(browser, name, appearance, still) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: still ? "reduce" : "no-preference",
    colorScheme: appearance,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === host ? route.continue() : route.abort(),
  );
  const shot = async (state) => {
    await page.evaluate(() => document.fonts.ready);
    await atRest(page);
    await page.screenshot({
      path: join(out, `${name}-${appearance}${still ? "-still" : ""}-${state}.png`),
      animations: "disabled",
    });
  };
  const open = async (view) => {
    await page.goto(`${base}remote?fixture&view=chat-${view}&appearance=${appearance}`, {
      timeout: 45_000,
    });
    await page.getByRole("textbox", { name: "Message" }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  const picker = page.getByRole("button", { name: "Model and agent" });
  const dialog = page.getByRole("dialog", { name: "Model and agent" });
  const select = (label) => dialog.getByRole("combobox", { name: label, exact: true });
  /** What moves a screen or a sheet in has set it down. */
  const settled = (selector) =>
    page.waitForFunction(
      (selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return box && box.left >= 0 && box.bottom <= innerHeight + 0.5;
      },
      selector,
      { polling: 50 },
    );
  try {
    // Before anything is paired the page is as light or as dark as the phone is.
    await page.goto(`${base}remote?fixture&view=unpaired`, { timeout: 45_000 });
    await page.getByRole("heading", { name: "Reach your computer from here." }).waitFor();
    assert.equal(await page.getByRole("link", { name: "Ghost ADE" }).getAttribute("href"), "/");
    assert.equal(
      await page.locator(".remote").evaluate((node) => getComputedStyle(node).backgroundColor),
      appearance === "light" ? "rgb(255, 255, 255)" : "rgb(9, 9, 9)",
    );
    await shot("unpaired");
    await barsBlend(page, "unpaired");

    // The list, a sheet that rises and goes back down, and a chat that comes in and goes back.
    await page.goto(`${base}remote?fixture&appearance=${appearance}`);
    const start = page.getByRole("button", { name: "New chat" });
    await start.waitFor();
    await shot("list");
    await barsBlend(page, "the list");
    // By the keyboard: a press with the pointer leaves the focus where it was in Safari.
    await start.press("Enter");
    const sheet = page.getByRole("dialog", { name: "New chat" });
    await sheet.waitFor();
    await settled(".remote-dialog");
    await shot("new-chat");
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await sheet.waitFor({ state: "detached" });
    assert.ok(await start.evaluate((node) => node === document.activeElement), "focus goes back");
    await page.getByRole("button", { name: /Tighten the hero spacing/ }).click();
    await page.getByRole("heading", { name: "Tighten the hero spacing" }).waitFor();
    const field = page.getByRole("textbox", { name: "Message" });
    await field.fill("Now check it in Safari.");
    const send = page.getByRole("button", { name: "Send", exact: true });
    assert.equal(
      await send.evaluate((node) => {
        const probe = document.createElement("i");
        probe.style.backgroundColor = "var(--g-accent)";
        node.append(probe);
        node.style.transition = "none";
        const same =
          getComputedStyle(probe).backgroundColor === getComputedStyle(node).backgroundColor;
        probe.remove();
        return same;
      }),
      true,
      "Send wears the ghost's blue",
    );
    await shot("typed");
    await barsBlend(page, "a chat", "--g-glass-layer");
    await page.getByRole("button", { name: "All chats" }).click();
    await start.waitFor();
    await settled(".remote-list-screen");
    await barsBlend(page, "the list again");

    // A command an agent asks for is code, without the backticks it was written between.
    await open("asking");
    const ask = page.locator(".remote-card-title");
    assert.doesNotMatch(await ask.textContent(), /`/);
    assert.equal(await ask.locator("code").textContent(), "pnpm test -- sidebar");
    await shot("asking");

    await open("images");
    await page.locator(".remote-document summary").click();
    await page.getByText(/Reproduce with a trackpad/).waitFor();
    await page.locator(".remote-photo img").first().waitFor();
    await page.locator(".remote-transcript").evaluate((node) => node.scrollTo(0, 0));
    await shot("attachments");
    await page.locator(".remote-work > summary").click();
    const viewed = page.locator(".remote-work .remote-output").filter({ hasText: "Frames.png" });
    await viewed.locator("summary").click();
    await viewed.getByRole("button", { name: "Open Frame pacing" }).click();
    const full = page.getByRole("dialog", { name: "Frame pacing" });
    await page.waitForFunction(
      (image) => image.complete && image.naturalWidth > 0,
      await full.locator("img").elementHandle(),
    );
    await shot("viewed");
    await full.getByRole("button", { name: "Done" }).click();
    assert.doesNotMatch(
      await page
        .locator(".remote-turn")
        .allTextContents()
        .then((rows) => rows.join("")),
      /aura-image:|\[Image:/,
    );

    await open("live");
    await page.getByRole("button", { name: "Stop" }).waitFor();
    await shot("live");
    await picker.click();
    await select("Agent").selectOption("codex");
    assert.ok(await dialog.getByRole("button", { name: "Switch to Codex" }).isDisabled());

    await open("idle");
    await picker.click();
    await select("Account").waitFor();
    await shot("pickers");
    await select("Speed").selectOption("fast");
    await dialog.getByRole("alert").waitFor();
    assert.equal(await select("Speed").inputValue(), "standard");
    await select("Account").selectOption("own");
    await dialog.getByRole("button", { name: "Switch account" }).click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(await select("Account").inputValue(), "work");
    await select("Thinking").selectOption("high");
    await dialog.getByRole("alert").waitFor();
    assert.equal(await select("Thinking").inputValue(), "normal");
    await shot("refused");

    await open("error");
    await page.locator(".remote-failure summary").click();
    await page.getByText(/Check that pnpm is installed/).waitFor();
    await shot("failed");
    assert.deepEqual(errors, []);
  } catch (error) {
    await shot("unexpected");
    throw error;
  } finally {
    await close(context);
  }
}

/**
 * What a request shows is what would be done, to its last character. The agent's own words for it
 * are not enough, a long text says how much there is and opens whole, also while no answer can
 * leave, and a character nobody would see is written out. On the narrowest phone.
 */
async function asksWhole(browser, name) {
  const context = await browser.newContext({
    viewport: { width: 320, height: 640 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const card = page.locator(".remote-card");
  const title = card.locator(".remote-card-title");
  const rows = (over = card) =>
    over
      .locator(".remote-asked > div")
      .evaluateAll((all) =>
        all.map((row) =>
          [row.querySelector("dt"), row.querySelector(".remote-asked-text")].map(
            (part) => part.textContent,
          ),
        ),
      );
  const command = (ask) => REQUESTS[ask].raw_input.command;
  const open = async (ask) => {
    await page.goto(`${base}remote?fixture&view=chat-asking&ask=${ask}`, { timeout: 45_000 });
    await card.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const wide = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll(".remote-card, .remote-card *")]
        .filter((node) => node.scrollWidth > node.clientWidth && node.clientWidth > 0)
        .map((node) => node.className || node.tagName),
    );
    assert.deepEqual(wide, [], `${ask}: wider than its place`);
  };
  /** The answers come into view with the chat's end, and nothing lies over them. */
  const answers = async (ask) => {
    const allow = card.getByRole("button", { name: "Allow once" });
    const over = () =>
      allow.evaluate((node) => {
        const { left, top, width, height } = node.getBoundingClientRect();
        return document.elementFromPoint(left + width / 2, top + height / 2) === node;
      });
    const deadline = Date.now() + 5000;
    while (!(await over()) && Date.now() < deadline) await page.waitForTimeout(20);
    assert.ok(await over(), `${ask}: its answers are out of sight`);
  };
  try {
    // Forty lines behind six plain words of the agent's own.
    await open("script");
    await answers("script");
    assert.equal(await title.textContent(), REQUESTS.script.title);
    assert.deepEqual(await rows(), [["command", command("script")]]);
    const hidden = () =>
      card
        .locator(".remote-asked-text")
        .first()
        .evaluate((text) => text.scrollHeight - text.clientHeight);
    assert.ok((await hidden()) > 100, "a long command is not folded");
    const more = card.getByRole("button", { name: "Show all 40 lines" });
    assert.equal(await more.getAttribute("aria-expanded"), "false");
    assert.equal(await more.evaluate((node) => node.closest("fieldset") === null), true);
    const top = () =>
      card
        .locator(".remote-asked-text")
        .first()
        .evaluate((text) => text.getBoundingClientRect().top);
    await more.focus();
    const before = await top();
    const stopped = (await more.boundingBox()).y;
    await more.press("Enter");
    const less = card.getByRole("button", { name: "Show less" });
    assert.equal(await less.getAttribute("aria-expanded"), "true");
    assert.equal(await hidden(), 0);
    // It opens downwards, and where they stopped reading stays in the view's upper half.
    await page.waitForTimeout(400);
    const moved = Math.round((await top()) - before);
    const pane = await page.locator(".remote-transcript").boundingBox();
    assert.ok(
      moved <= 0 && stopped + moved >= pane.y + pane.height / 4 - 1,
      `${name}: a long command moved by ${moved}px as it opened`,
    );
    const latest = page.getByRole("button", { name: "Latest" });
    await latest.waitFor();
    await less.evaluate((node) => node.click());
    await latest.waitFor({ state: "detached" });
    await answers("script");

    // The command's own backticks stay in it, and what the title says is not said twice.
    await open("terminal");
    await answers("terminal");
    assert.equal(await title.textContent(), `Run ${command("terminal")}`);
    assert.equal(await title.locator("code").textContent(), command("terminal"));
    assert.deepEqual(await rows(), [
      ["shell", "Git Bash"],
      ["folder", "the chat's folder"],
    ]);

    await open("windows");
    await answers("windows");
    assert.equal(await title.textContent(), "Run this command");
    const windows = [
      ["command", command("windows")],
      ["cwd", REQUESTS.windows.raw_input.cwd],
      ["reason", REQUESTS.windows.raw_input.reason],
      ["additionalPermissions", JSON.stringify(REQUESTS.windows.raw_input.additionalPermissions)],
    ];
    assert.deepEqual(await rows(), windows);

    // An answer is read whole, however long the rule is that it names, and on a line of its own.
    await open("rule");
    await answers("rule");
    const [once, always, reject] = await card.locator(".remote-button").evaluateAll((all) =>
      all.map((node) => {
        const { width, height } = node.getBoundingClientRect();
        return { label: node.textContent, width: Math.round(width), height: Math.round(height) };
      }),
    );
    assert.equal(always.label, REQUESTS.rule.options[1].label);
    assert.ok(
      always.width === once.width && always.height > once.height && reject.height === once.height,
      `a long answer and its neighbours: ${JSON.stringify([once, always, reject])}`,
    );

    // One whose rules have no room in it says where they hold, and a note above has all of them.
    await open("rules");
    await answers("rules");
    assert.match(
      await card.locator(".remote-button").nth(1).textContent(),
      /^Always allow Bash\(.+… in this project$/,
    );
    assert.deepEqual(await rows(), [
      ["command", command("rules")],
      ["note", REQUESTS.rules.content[0].text],
    ]);

    // Only the agent's own words for a command give way to the title, not what reads as they do.
    await open("sandbox");
    assert.equal(await title.textContent(), "true");
    assert.deepEqual(await rows(), [
      ["command", command("sandbox")],
      ["dangerouslyDisableSandbox", "true"],
    ]);

    await open("hidden");
    assert.equal(await title.textContent(), "Run cat notes-<U+202E>txt.sh");

    await open("cut");
    await answers("cut");
    await card
      .getByText("This is only the beginning of 48,213 bytes. Read the rest on your computer.")
      .waitFor();

    await open("edit");
    await answers("edit");
    const lines = (op) => card.locator(`.remote-asked-text [data-op=${op}]`).allTextContents();
    assert.deepEqual(
      [await lines("remove"), await lines("add")],
      [["-     <nav>"], ['+     <nav aria-label="Projects">']],
    );

    // Two texts that read the same say how they differ, where no change says it for them.
    await open("ends");
    assert.deepEqual(await rows(), [
      ...Object.entries(REQUESTS.ends.raw_input),
      ["note", "Only line breaks change."],
    ]);

    await open("line");
    await card.getByRole("button", { name: "Show all 2,008 characters" }).press("Enter");
    assert.equal(await hidden(), 0);
    assert.equal((await rows())[0][1], command("line"));

    // Once it no longer waits, each is a line among the steps: what became of it, and whose doing
    // that was, then what it was for. A step the person refused was declined; it did not fail.
    await page.goto(`${base}remote?fixture&view=chat-outcomes`, { timeout: 45_000 });
    await page.locator(".remote-work > summary").last().click();
    const settled = page.locator("p.remote-settled, .remote-settled > summary");
    await settled.last().waitFor();
    const [which, where] = CHOICES;
    assert.deepEqual(await settled.allTextContents(), [
      `You answered: Only the old ones · Chromium, WebKit · ${which.question} ${where.question}`,
      "You chose: Allow once · Run this command",
      `You chose: ${REQUESTS.rule.options[1].label} · ${REQUESTS.rule.title}`,
      "You chose: Reject · Edit src/index.css",
      `Auto-approved: Allow once · Run ${command("terminal")}`,
      "Withdrawn by the agent · Edit src/components/Sidebar.tsx",
      "You chose: Allow once · Open fonts.example.com",
    ]);
    const steps = await page
      .locator(".remote-work-list")
      .last()
      .evaluate((list) => {
        const left = (part) => part.getBoundingClientRect().left;
        return {
          wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          names: [...list.querySelectorAll(".remote-step-list li")].map((step) => [
            step.dataset.state,
            step.querySelector("summary, .remote-step-label").lastElementChild.textContent,
            getComputedStyle(step).color,
          ]),
          // Its words begin where the steps' do.
          off: [
            ...list.querySelectorAll("p.remote-settled > span, .remote-settled > summary > span"),
          ].map((words) =>
            Math.abs(left(words) - left(list.querySelector(".remote-step-label > span"))),
          ),
        };
      });
    assert.equal(steps.wide, 0, `${name}: an answered request is wider than the page`);
    assert.ok(
      steps.off.every((off) => off < 0.6),
      `${name}: answered requests stand ${steps.off}px off the steps`,
    );
    assert.deepEqual(
      steps.names.map(([state, says]) => [state, says]),
      [
        ["completed", "Done"],
        ["completed", "Done"],
        ["declined", "Declined"],
        ["completed", "Done"],
        ["failed", "Failed"],
        ["completed", "Done"],
      ],
    );
    assert.equal(
      steps.names[2][2],
      steps.names[0][2],
      "a declined step is not as quiet as the rest",
    );
    assert.notEqual(steps.names[2][2], steps.names[4][2]);

    // It opens to all that was asked, as before the answer, unless its line says all of that.
    assert.deepEqual(
      await page.locator("p.remote-settled").allTextContents(),
      ["You chose: Allow once · Open fonts.example.com"],
      "what an answered request asked for cannot be read again",
    );
    const answered = page.locator('details.remote-settled:not([data-kind="question"])').first();
    await answered.locator("summary").click();
    assert.deepEqual(await rows(answered), windows);
    // So does a question, to each of its parts. The tool it was asked with is no step beside it.
    const question = page.locator('.remote-settled[data-kind="question"]');
    assert.equal(await page.getByText(/ask(ed|ing)? 2 questions/i).count(), 0, "said twice");
    await question.locator("summary").click();
    assert.deepEqual(await question.locator("dt, dd").allTextContents(), [
      which.question,
      "Only the old ones",
      where.question,
      "Chromium, WebKit",
    ]);
    await page.setViewportSize({ width: 280, height: 653 });
    const small = await question.locator("summary > span").evaluate((line) => ({
      shown: Math.round(line.clientHeight / Number.parseFloat(getComputedStyle(line).lineHeight)),
      cut: line.scrollHeight > line.clientHeight,
    }));
    assert.deepEqual(
      small,
      { shown: 3, cut: true },
      "an answered question's line on the narrowest phone",
    );

    // A question that waits no longer says the same of itself: not each of them was answered.
    await page.goto(`${base}remote?fixture&view=chat-questions`, { timeout: 45_000 });
    await page.getByText("In a shared clock").waitFor();
    assert.deepEqual(await page.locator(".remote-settled > summary").allTextContents(), [
      "You answered: Yes · Run the frame tests after the fix?",
      "Dismissed · Change the scroll bar as well?",
      "Withdrawn by the agent · Keep the old pacer beside it?",
      "You answered: orbit · Where should the preview go?",
      "You declined · Sign in to publish the preview.",
    ]);
    // A form and a link open to whose they were, and to what was filled in or where it led.
    const inside = async (at) => {
      const one = page.locator(".remote-settled").nth(at);
      await one.locator("summary").click();
      return one.locator("p, dt, dd").allTextContents();
    };
    assert.deepEqual(await inside(3), [
      ...["Where should the preview go?", "From the deploy MCP server."],
      ...["Project name", "orbit", "Email me when it is live", "No answer"],
    ]);
    assert.deepEqual(await inside(4), [
      ...["Sign in to publish the preview.", "From the deploy MCP server."],
      "https://example.com/login/device",
    ]);
    // One answer to one question: words of one's own take the place of a choice, and a choice of
    // them. The computer takes no answer that holds both.
    const own = page.getByRole("textbox", {
      name: "Another answer to: Where should the pacer live?",
    });
    const picked = async () => [
      await page.locator(".remote-choice input:checked").count(),
      await own.inputValue(),
      await page.getByRole("button", { name: "Answer", exact: true }).isEnabled(),
    ];
    assert.deepEqual(await picked(), [0, "", false]);
    await page.getByText("In a shared clock").click();
    assert.deepEqual(await picked(), [1, "", true]);
    await own.fill("In a worker");
    assert.deepEqual(await picked(), [0, "In a worker", true], "words over a choice");
    await page.getByText("In the scroll handler").click();
    assert.deepEqual(await picked(), [1, "", true], "a choice over words");
    await own.fill("  ");
    assert.deepEqual(await picked(), [0, "  ", false], "an answer of spaces");
    // Of several, each wants an answer. One without choices is written, and one that takes several
    // choices takes words beside them.
    await page.goto(`${base}remote?fixture&view=chat-questions&ask=several`, { timeout: 45_000 });
    const answer = page.getByRole("button", { name: "Answer", exact: true });
    const write = page.getByRole("textbox", {
      name: "Your answer to: What should the package be called?",
    });
    assert.equal(await write.getAttribute("placeholder"), "Your answer");
    await write.fill("orbit");
    assert.equal(await answer.isEnabled(), false, "one of two answered");
    await page.getByText("In the app").click();
    await page.getByText("On the site").click();
    const beside = page.getByRole("textbox", {
      name: "Another answer to: Where should it be used?",
    });
    assert.equal(await beside.getAttribute("placeholder"), "Something else");
    await beside.fill("In the docs");
    assert.equal(await page.locator(".remote-choice input:checked").count(), 2);
    assert.equal(await answer.isEnabled(), true);
    // Several paragraphs in one question: the first asks, the rest is read under it in its lines.
    for (const [ask, where, lines] of [
      ["plan", ".remote-card-form legend", 6],
      ["confirm", ".remote-card-title", 2],
    ]) {
      await page.goto(`${base}remote?fixture&view=chat-questions&ask=${ask}`, { timeout: 45_000 });
      const drawn = await page.locator(where).evaluate((element) => {
        const rest = element.querySelector(".remote-asked-rest");
        const weight = (part) => Number(getComputedStyle(part).fontWeight);
        return [rest.innerText.split("\n").length, weight(rest) < weight(element)];
      });
      assert.deepEqual(drawn, [lines, true], `a question of several paragraphs (${ask})`);
    }
  } catch (error) {
    await page.screenshot({ path: join(out, `${name}-asks-whole.png`) });
    throw error;
  } finally {
    await close(context);
  }
}

/**
 * What somebody named, what an agent answers with and what it runs can be one long word: it breaks or
 * is cut with dots. Nothing gets wider than the screen for it. A command of a common length made the
 * chat more than twice as wide as a phone while it ran, and the person's own message left the view.
 */
async function longWords(browser, name) {
  // A screen slides in, and stands out of the page while it does: that takes one frame here.
  const page = await browser.newPage({
    viewport: { width: 320, height: 640 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(30_000);
  try {
    for (const [view, ...places] of [
      ["list", ".remote-list h2", ".remote-chat-text strong", ".remote-chat-text span"],
      ["pair", ".remote-said p"],
      ["ended", ".remote-said p", ".remote-stack .remote-button"],
      ["chat-live", ".remote-working .remote-steps-name", ".remote-user", ".remote-bar h1"],
      ["chat-idle", ".remote-steps .remote-steps-name", ".remote-markdown p"],
      ["chat-questions", ".remote-settled > p:not([class])", ".remote-answered-over"],
      ["chat-questions", ".remote-choice strong", ".remote-choice span span"],
      ["chat-questions&ask=confirm", ".remote-card-title", ".remote-asked-rest"],
      ["chat-questions&ask=form", ".remote-form label[for]", ".remote-form legend"],
      ["chat-questions&ask=form", ".remote-form .remote-notice", ".remote-form strong"],
      ["chat-questions&ask=form", ".remote-form .remote-error"],
      ["chat-asking&ask=script", ".remote-card-title", ".remote-asked dd", ".remote-asked dt"],
      ["chat-asking", ".remote-card-actions .g-button"],
      ["chat-error", ".remote-failure strong"],
    ]) {
      await page.goto(`${base}remote?fixture&view=${view}`, { timeout: 45_000 });
      if (view.endsWith("=form")) await page.getByRole("button", { name: "Answer" }).click();
      for (const place of places) await page.locator(place).first().waitFor({ state: "attached" });
      const wide = await page.evaluate(async (places) => {
        for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
        for (const part of document.querySelectorAll("details")) part.open = true;
        return places.flatMap((place) => {
          const element = document.querySelector(place);
          if (!element?.textContent.trim()) return [`${place} is not there`];
          const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
          const said = text.data;
          text.data = "averylongnamewithoutaplacetobreakit".repeat(8);
          const out = [
            ...document.querySelectorAll("html, .remote, .remote-list, .remote-transcript"),
          ]
            .filter((box) => box.scrollWidth > box.clientWidth)
            .map((box) => `${place} makes ${box.className || "the page"} ${box.scrollWidth} wide`);
          text.data = said;
          return out;
        });
      }, places);
      assert.deepEqual(wide, [], `${name} ${view}`);
    }
  } catch (error) {
    await page.screenshot({ path: join(out, `${name}-long-words.png`) });
    throw error;
  } finally {
    await close(page);
  }
}

/**
 * The newest words stay above a phone's keyboard, also right after a stretch of work was folded: the
 * browser then moves the view by itself, which was taken for the reader's own scrolling, and the end
 * went under the keyboard. A reader further up is left alone, and so is one who has opened something:
 * the line they pressed stays, and closing it brings the end back. The visible area plays the
 * keyboard.
 */
async function keepsItsEnd(browser, name) {
  // Only with a touch screen does Chromium bring back the place a fold took away.
  const context = await browser.newContext({
    viewport: { width: 412, height: 839 },
    hasTouch: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const keyboard = (up, fold = false) =>
    page.evaluate(
      ([up, fold]) => {
        if (fold) [...document.querySelectorAll(".remote-work > summary")].at(-1).click();
        const area = window.visualViewport;
        const height = up ? innerHeight - 320 : innerHeight;
        Object.defineProperty(area, "height", { configurable: true, get: () => height });
        area.dispatchEvent(new Event("resize"));
      },
      [up, fold],
    );
  const view = () =>
    page.locator(".remote-transcript").evaluate((node) => ({
      top: node.scrollTop,
      left: node.scrollHeight - node.scrollTop - node.clientHeight,
    }));
  const atItsEnd = async (what) => {
    const deadline = Date.now() + 5000;
    while ((await view()).left > 1 && Date.now() < deadline) await page.waitForTimeout(20);
    // Whatever scrolled has said so by now, and the page has answered it.
    await page.waitForTimeout(150);
    const { left } = await view();
    assert.ok(left <= 1, `${name}, ${what}: ${left}px of the newest words are out of view`);
  };
  const work = page.locator(".remote-work > summary").last();
  const steps = page.locator(".remote-work-list").last();
  /** Presses a line where it is, and says how far it went, frame by frame. */
  const press = async (line) => {
    await line.evaluate((node) => {
      window.__way = [node.getBoundingClientRect().top];
      const step = () => {
        const now = node.getBoundingClientRect().top;
        if (Math.abs(now - window.__way.at(-1)) > 0.5) window.__way.push(now);
        window.__walk = requestAnimationFrame(step);
      };
      cancelAnimationFrame(window.__walk);
      window.__walk = requestAnimationFrame(step);
    });
    const { x, y, width, height } = await line.boundingBox();
    await page.touchscreen.tap(x + width / 3, y + height / 2);
    await page.waitForTimeout(500);
    return page.evaluate(() => window.__way.map(Math.round));
  };
  /** By touch: a busy Firefox now and then loses a press of the mouse that comes after one. */
  const say = async () => {
    await page.getByRole("textbox", { name: "Message" }).fill("One more thing.");
    await page.getByRole("button", { name: "Send" }).tap();
  };
  try {
    for (const atOnce of [false, true]) {
      const how = atOnce
        ? "work folds as the keyboard comes"
        : "work folds, then the keyboard comes";
      await page.goto(`${base}remote?fixture&view=chat-answered`, { timeout: 45_000 });
      await work.waitFor();
      await atItsEnd("as it opens");
      const way = await press(work);
      await steps.waitFor();
      const pane = await page.locator(".remote-transcript").boundingBox();
      assert.ok(
        way.every((place, at) => at === 0 || place < way[at - 1]) &&
          way.at(-1) >= pane.y + pane.height / 4 - 1,
        `${name}: work unfolds and its line goes ${way}`,
      );
      if (atOnce) await keyboard(true, true);
      else {
        assert.equal((await press(work)).at(-1), way[0], `${name}: work folds to another view`);
        await steps.waitFor({ state: "hidden" });
        await atItsEnd("work folds");
        await keyboard(true);
      }
      await atItsEnd(how);
      await keyboard(false);
      await atItsEnd("the keyboard goes");
    }

    // What has room under its line does not move it, and what they say next takes them to it.
    await page.goto(`${base}remote?fixture&view=chat-outcomes`, { timeout: 45_000 });
    await work.waitFor();
    await press(work);
    const answered = page.locator(".remote-settled > summary").first();
    await answered.waitFor();
    const quiet = page.locator(".remote-output > summary").last();
    await quiet.scrollIntoViewIfNeeded();
    for (const what of ["opens", "closes"])
      assert.equal((await press(quiet)).length, 1, `${name}: a step ${what} and its line moves`);
    await page.goto(`${base}remote?fixture&view=chat-outcomes`, { timeout: 45_000 });
    await work.waitFor();
    await atItsEnd("as it opens");
    await press(work);
    assert.ok((await view()).left > 80, `${name}: what was opened is not in view`);
    await say();
    await atItsEnd("a message sent from under an open part");
    await page.goto(`${base}remote?fixture&view=chat-answered`, { timeout: 45_000 });
    await work.waitFor();
    await keyboard(true);
    await atItsEnd("the keyboard comes");
    await page.locator(".remote-transcript").evaluate((node) => node.scrollTo(0, 0));
    await page.getByRole("button", { name: "Latest" }).waitFor();
    await say();
    await atItsEnd("a message sent from further up");

    // Further up: the view stays, and "Latest" says that there is more, until a fold brings the end.
    await page.goto(`${base}remote?fixture&view=chat-answered`, { timeout: 45_000 });
    await work.waitFor();
    await keyboard(true);
    await atItsEnd("the keyboard comes again");
    await page.locator(".remote-transcript").evaluate((node) => node.scrollTo(0, 0));
    const latest = page.getByRole("button", { name: "Latest" });
    await latest.waitFor();
    // From code: a press would bring the line into view first, and this one lies below it.
    const fold = () => work.evaluate((node) => node.click());
    await fold();
    await steps.waitFor();
    await page.waitForTimeout(150);
    assert.equal((await view()).top, 0, `${name}: a reader further up was moved`);
    await keyboard(false);
    await page.locator(".remote-transcript").evaluate((node) => {
      node.scrollTop = node.scrollHeight - node.clientHeight - 85;
    });
    await latest.waitFor();
    await fold();
    await latest.waitFor({ state: "detached" });

    // The keyboard comes with the chat, before the page has heard how large either is.
    await page.addInitScript(() => {
      new MutationObserver((_, watch) => {
        if (!document.querySelector(".remote-work")) return;
        watch.disconnect();
        const area = window.visualViewport;
        const height = innerHeight - 320;
        Object.defineProperty(area, "height", { configurable: true, get: () => height });
        area.dispatchEvent(new Event("resize"));
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${base}remote?fixture&view=chat-answered`, { timeout: 45_000 });
    await work.waitFor();
    await atItsEnd("the keyboard comes as the chat opens");
  } catch (error) {
    await page.screenshot({ path: join(out, `${name}-keeps-its-end.png`) });
    throw error;
  } finally {
    await close(context);
  }
}

/** By touch on the smallest phone and on one on its side, with a keyboard this high; and by keys. */
const FORMS = [
  { width: 320, height: 568, covered: 260, appearance: "light" },
  { width: 667, height: 375, covered: 210, appearance: "dark" },
  { width: 390, height: 844, covered: 0, appearance: "dark" },
];

/**
 * A whole form, as the computer asks it. A field is what its kind asks for, and stands in the view
 * with its question and what is said about it. Its mistakes are told there once an answer was tried,
 * and what is sent is what was filled in. That is not lost when the agent goes on, an answer does
 * not get through, the computer is away or the chat is left for another.
 */
async function fillsInForm(browser, name, { width, height, covered, appearance }) {
  const hook =
    "Which address should it call once the preview is live and every one of its checks has passed?";
  const words = "The preview is up.\nIt goes away on Friday.\n\nSay so if you need it longer.";
  const text = (id, text) => ({ id, value: { type: "text", text } });
  const number = (id, number) => ({ id, value: { type: "number", number } });
  const choices = (id, selected) => ({ id, value: { type: "choices", selected } });
  const plan = [
    "Take out what can wait.",
    "Add what is missing.",
    "Its order is the order of the work.",
    "",
    "An empty line parts two days.",
    "The last one is short.",
  ].join("\n");
  const asks = (id, label, description, kind) => ({
    id,
    label,
    description,
    required: false,
    kind,
  });
  const any = { min_length: null, max_length: null, min_items: null, max_items: null };
  /** Characters nobody would see, lines that end, and a question and a text taller than the view. */
  const odd = {
    type: "form",
    message: "Say\u202e it",
    source: "de\u202eploy",
    fields: [
      asks("one", "Which\u202e one", "Any\u202e will do.\nOr both.", {
        ...any,
        type: "choice",
        multiple: true,
        options: ["This\u202e one"],
        default: [],
      }),
      asks("two", `The plan\n\n${plan}`, null, {
        ...any,
        type: "text",
        format: null,
        default: Array.from({ length: 30 }, (_, line) => `Step ${line + 1}`).join("\n"),
      }),
    ],
  };
  const at = `${name} ${width}x${height}`;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: true,
    reducedMotion: "reduce",
    colorScheme: appearance,
    timezoneId: "America/New_York",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const transcript = page.locator(".remote-transcript");
  const form = page.locator(".remote-form");
  const field = (label) => form.getByLabel(label, { exact: true });
  const button = (label) => page.getByRole("button", { name: label, exact: true });
  const message = page.getByRole("textbox", { name: "Message" });
  const open = async (ask) => {
    const look = `appearance=${appearance}`;
    await page.goto(`${base}remote?fixture&view=chat-questions&ask=${ask}&${look}`, {
      timeout: 45_000,
    });
    await page.locator(".remote-card-form").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await atRest(page);
  };
  const drawn = () =>
    page.evaluate(async () => {
      for (let frame = 0; frame < 4; frame += 1) await new Promise(requestAnimationFrame);
    });
  /** The visible area plays the keyboard. */
  const keyboard = async (high) => {
    await page.evaluate((high) => {
      const area = window.visualViewport;
      const left = innerHeight - high;
      Object.defineProperty(area, "height", { configurable: true, get: () => left });
      area.dispatchEvent(new Event("resize"));
    }, high);
    await drawn();
  };
  /** By touch, and the keyboard comes; or by the keys, where nothing does. */
  const into = async (one) => {
    if (covered) await one.tap();
    else await one.focus();
    await keyboard(covered);
  };
  /** Never with the mouse: under load Firefox once left a row pressed, as if it were still held. */
  const press = (one, key = "Space") => (covered ? one.tap() : one.press(key));
  const answer = () => press(button("Answer"), "Enter");
  /**
   * What has the focus is in the view, with its question and what is said about it. A keyboard can
   * leave less room than all of that wants: then the field is.
   */
  const inFocus = async (label, what) => {
    await drawn();
    const [named, out] = await page.evaluate(() => {
      const node = document.activeElement;
      const part = node.closest(".remote-choice:not(:first-child), [data-field]") ?? node;
      const view = document.querySelector(".remote-transcript").getBoundingClientRect();
      const box = part.getBoundingClientRect();
      const { top, bottom } = box.height > view.height ? node.getBoundingClientRect() : box;
      return [
        (node.labels?.[0] ?? node).textContent,
        Math.max(0, Math.round(view.top - top), Math.round(bottom - view.bottom)),
      ];
    });
    assert.deepEqual([named, out], [label, 0], `${at}: ${what} is out of the view`);
  };
  const write = async (label, written) => {
    await into(field(label));
    await inFocus(label, "what is filled in");
    assert.equal(await message.isVisible(), !covered, `${at}: the message box takes the room`);
    assert.equal(await button("Latest").count(), 0, `${at}: a button lies over ${label}`);
    await field(label).fill("");
    await page.keyboard.type(written);
    await keyboard(0);
    assert.equal(await message.isVisible(), true, `${at}: the message box does not come back`);
  };
  /** Firefox shows what was typed a moment later, and would go back up for it. */
  const typeLine = async (written) => {
    await page.keyboard.type(written);
    await drawn();
    await page.keyboard.press("Enter");
  };
  const topOf = (one) => one.evaluate((node) => Math.round(node.getBoundingClientRect().top));
  const sent = () => page.evaluate(() => window.remoteFixture.answers);
  const wrong = () => form.locator(".remote-error").allTextContents();
  const held = () =>
    form
      .locator("input, textarea")
      .evaluateAll((all) =>
        all.map((one) => (/radio|checkbox/.test(one.type) ? one.checked : one.value)),
      );
  const refused = page.getByText("This is a fixture: no computer is connected.");
  const passes = async (what) => {
    // In the page itself. Otherwise axe opens one of its own, and where Firefox cannot close that
    // again (`close`) nobody ever hears.
    const { violations } = await new AxeBuilder({ page })
      .setLegacyMode()
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .include(".remote-card")
      .analyze();
    const found = violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)]);
    assert.deepEqual(found, [], `${at}: ${what}`);
  };
  try {
    await open("form");
    const [source] = await form.locator(":scope > .remote-notice").allTextContents();
    assert.equal(source, "From the deploy MCP server.");
    const made = await form.locator("[data-field]").evaluateAll((parts) =>
      parts.map((part) => {
        const inputs = [...part.querySelectorAll("input, textarea")];
        const [first] = inputs;
        const chosen = inputs.map((one) => (one.checked ? "x" : "-")).join("");
        const about = [part, first].map((one) => one.getAttribute("aria-describedby") ?? "");
        return [
          part.querySelector("label[for], legend, strong").textContent,
          first.getAttribute("type") ?? first.localName,
          /radio|checkbox/.test(first.type) ? chosen : first.value,
          [first.inputMode, first.getAttribute("autocomplete")].filter(Boolean).join(),
          document.getElementById(about.join(""))?.textContent ?? "",
        ];
      }),
    );
    assert.deepEqual(made, [
      ["Project name", "text", "", "", "Lowercase letters and dashes."],
      ["Region", "radio", "---", "", ""],
      ["Copies (optional)", "text", "2", "numeric,off", ""],
      ["Memory in GB (optional)", "text", "", "decimal,off", ""],
      // The numbers of an iPhone's keyboard have no minus.
      ["Hours from UTC (optional)", "text", "", "off", ""],
      ["Email me when it is live", "checkbox", "-", "", "One message, and no more."],
      ["Email (optional)", "email", "", "email", ""],
      [`${hook} (optional)`, "url", "", "", ""],
      ["Take it down on (optional)", "date", "", "", ""],
      ["Publish at (optional)", "datetime-local", "2026-11-05T03:30", "", ""],
      ["What should it watch?", "checkbox", "x--", "", "One or two."],
      ["Words for the team", "textarea", words, "", ""],
    ]);
    const drawing = await page.evaluate(() => {
      const all = (which) => [...document.querySelectorAll(which)];
      const high = (one) => one.getBoundingClientRect().height;
      const size = (one) => Number.parseFloat(getComputedStyle(one).fontSize);
      const long = document.querySelector(".remote-form textarea");
      return {
        low: all(".remote-form :is(input.g-input, .remote-choice, button)")
          .filter((one) => Math.round(high(one)) < 44)
          .map((one) => one.outerHTML),
        // A phone zooms into a field whose words are any smaller.
        small: all(".remote-form :is(.g-input, .g-textarea)").filter((one) => size(one) < 16)
          .length,
        // A choice's row reaches 8px past the words round it, still inside the card.
        wide: all("html, .remote-card, .remote-card :not(input)")
          .filter((one) => {
            const past = one.querySelector(".remote-choice") && !one.matches("html, .remote-card");
            return one.scrollWidth > one.clientWidth + (past ? 8 : 0) && one.clientWidth > 0;
          })
          .map((one) => one.outerHTML),
        unread: long.scrollHeight - long.clientHeight,
        // Boxes and dots stand beside their words, and those one under the other.
        marks: all(".remote-form .remote-choice").map((row) => {
          const [mark, said] = ["input", "strong"].map((which) =>
            row.querySelector(which).getClientRects().item(0),
          );
          return [said.left - mark.left, mark.top + mark.height / 2 - said.top - said.height / 2]
            .map(Math.round)
            .join();
        }),
      };
    });
    assert.deepEqual(
      drawing,
      { low: [], small: 0, wide: [], unread: 0, marks: Array(7).fill("28,0") },
      at,
    );
    await passes("a form");

    await answer();
    assert.deepEqual(await wrong(), ["Project name is required.", "Choose one for Region."]);
    await inFocus("Project name", "the first mistake");
    assert.deepEqual(
      await field("Project name").evaluate((one) => [
        one.getAttribute("aria-invalid"),
        ...one
          .getAttribute("aria-describedby")
          .split(" ")
          .map((id) => document.getElementById(id).textContent),
      ]),
      ["true", "Lowercase letters and dashes.", "Project name is required."],
    );
    await passes("a form with mistakes");

    // What is picked stays under the finger, also where a browser gives it no focus.
    await field("Tokyo").scrollIntoViewIfNeeded();
    await drawn();
    const tokyo = await topOf(field("Tokyo"));
    await press(field("Tokyo"));
    await drawn();
    assert.deepEqual(await wrong(), ["Project name is required."]);
    assert.equal(await topOf(field("Tokyo")), tokyo, `${at}: a choice moves as it is made`);
    // The key that ends a line sends a form as its button does: both go to the next mistake.
    await press(field("Errors"));
    await into(field("Project name"));
    await typeLine("preview-1");
    assert.deepEqual(await wrong(), ["Choose at least 1."]);
    await inFocus("Errors", "the next mistake");
    await keyboard(0);
    await answer();
    await inFocus("Errors", "the mistake that is left");
    await press(field("Errors"));
    assert.deepEqual(await wrong(), []);
    for (const [label, written, says] of [
      ["Copies (optional)", "9", "Copies must be at most 5."],
      ["Memory in GB (optional)", "1,500", "Write Memory in GB without a comma."],
      ["Email (optional)", "nobody", "Email must be an email address."],
    ]) {
      await write(label, written);
      assert.deepEqual(await wrong(), [says]);
      await field(label).fill("");
    }
    await write("Copies (optional)", "3");
    await write("Memory in GB (optional)", "1,5");
    await write("Hours from UTC (optional)", "-5");
    await press(field("Email me when it is live"));
    await write("Email (optional)", "team@example.com");
    await write(`${hook} (optional)`, "https://example.com/hook");
    await field("Take it down on (optional)").fill("2026-11-20");
    await press(field("Visits"));

    if (!covered) {
      // Tab brings what it goes to with its question, also from past the view's edge.
      const past = await field("Hours from UTC (optional)").evaluate((one) => {
        one.focus();
        const view = one.closest(".remote-transcript");
        const top = () => one.getBoundingClientRect().top - view.getBoundingClientRect().top;
        view.scrollTop += top();
        return Math.round(top());
      });
      assert.equal(past, 0, `${at}: the field before it is in the view`);
      await page.keyboard.press("Shift+Tab");
      await inFocus("Memory in GB (optional)", "what Tab went to");
      // What has the focus is marked in the app's own colour, not in the website's.
      for (const [one, line] of [
        [field("Copies (optional)"), "1px"],
        [field("Ireland"), "2px"],
        [button("Decline"), "2px"],
      ]) {
        await one.focus();
        await drawn();
        const [mark, own] = await one.evaluate((node) => {
          const probe = node.parentElement.appendChild(document.createElement("i"));
          probe.style.color = "var(--g-focus)";
          const { color } = getComputedStyle(probe);
          probe.remove();
          const { outlineWidth, outlineStyle, outlineColor } = getComputedStyle(node);
          return [`${outlineWidth} ${outlineStyle} ${outlineColor}`, color];
        });
        assert.equal(mark, `${line} solid ${own}`, `${at}: the focus`);
      }
    }

    // The agent goes on: what is being filled in stays where it is.
    const last = field("Words for the team");
    await into(last);
    const before = await topOf(last);
    await page.evaluate(() => window.remoteFixture.says("Still reading the logs."));
    await page.getByText("Still reading the logs.").waitFor();
    await inFocus("Words for the team", "what was there before");
    assert.equal(await topOf(last), before, `${at}: a field moves as the agent goes on`);
    await last.evaluate((one) => one.setSelectionRange(one.value.length, one.value.length));
    await page.keyboard.press("Enter");
    await page.keyboard.type("Thanks.");
    await keyboard(0);

    const filled = await held();
    await answer();
    await refused.waitFor();
    assert.deepEqual(await sent(), [
      {
        request: "q1",
        answer: {
          type: "form",
          accept: true,
          values: [
            text("name", "preview-1"),
            choices("region", [2]),
            number("copies", 3),
            number("memory", 1.5),
            number("offset", -5),
            { id: "tell", value: { type: "boolean", value: true } },
            text("mail", "team@example.com"),
            text("hook", "https://example.com/hook"),
            text("until", "2026-11-20"),
            text("at", "2026-11-05T08:30:00.000Z"),
            choices("watch", [0, 2]),
            text("words", `${words}\nThanks.`),
          ],
        },
      },
    ]);
    assert.deepEqual(await held(), filled, `${at}: an answer did not get through`);
    await press(button("All chats"), "Enter");
    await form.waitFor({ state: "detached" });
    await press(page.getByRole("button", { name: /Ship the frame pacing fix/ }), "Enter");
    await form.waitFor();
    assert.deepEqual(await held(), filled, `${at}: the chat was left`);

    // While the computer is away only the answers wait.
    const away = async (is) => {
      await page.evaluate((is) => window.remoteFixture.away(is), is);
      await drawn();
      return form
        .locator(".remote-card-actions button")
        .evaluateAll((all) => all.map((one) => [one.textContent, one.disabled]));
    };
    const all = (is) => ["Answer", "Decline", "Dismiss"].map((label) => [label, is]);
    assert.deepEqual(await away(true), all(true), `${at}: the computer is away`);
    await write("Copies (optional)", "4");
    assert.deepEqual(await away(false), all(false), `${at}: the computer is back`);
    if (covered) {
      // Further up, past the form, there is a way back.
      await transcript.evaluate((view) => view.scrollTo(0, 0));
      await button("Latest").waitFor();
    }
    await page.evaluate(() => {
      const { answers, settles } = window.remoteFixture;
      settles("q1", answers[0].answer);
    });
    await form.waitFor({ state: "detached" });
    assert.match(
      await page.locator(".remote-settled > summary").last().textContent(),
      /^You answered: preview-1 · Tokyo · 3 · 1.5 · -5 · Yes · /,
    );

    await open("own-form");
    assert.equal(await form.getByText("MCP server").count(), 0, "an agent's own form");
    // A mistake is in the view with its field the first time it is told as well.
    await field("Anything else?").fill("");
    await into(field("Project name"));
    await typeLine("orbit");
    assert.deepEqual(await wrong(), ["This is required."]);
    await inFocus("Anything else?", "a mistake told for the first time");
    await keyboard(0);
    // Words of one's own choose "Other", which stands for them, and go with it.
    await write("Other answer (optional)", "Garage");
    assert.deepEqual(await held(), ["orbit", "2", true, false, true, "Garage", false, ""]);
    await press(field("Other"));
    assert.deepEqual(await held(), ["orbit", "2", true, false, false, "", false, ""]);
    await press(button("Decline"), "Enter");
    await refused.waitFor();
    await press(button("Dismiss"), "Enter");
    await page.waitForFunction(() => window.remoteFixture.answers.length === 2);
    assert.deepEqual(await sent(), [
      { request: "q1", answer: { type: "form", accept: false, values: [] } },
      { request: "q1", answer: null },
    ]);
    // Whatever an agent wrote is read in its lines, with the characters nobody would see.
    await page.evaluate((odd) => {
      window.remoteFixture.settles("q1", null);
      window.remoteFixture.asks(odd);
    }, odd);
    await page.getByText("Say<U+202E> it").waitFor();
    assert.deepEqual(
      await page
        .locator(".remote-card")
        .locator(".remote-card-title, .remote-notice, legend, strong")
        .evaluateAll((all) => all.map((one) => one.innerText)),
      [
        "Say<U+202E> it",
        "From the de<U+202E>ploy MCP server.",
        "Which<U+202E> one (optional)",
        "This<U+202E> one",
        "Any<U+202E> will do.\nOr both.",
      ],
    );
    // However much a question says, and its field holds, the field is in the view.
    await into(form.locator("textarea"));
    await inFocus(`The plan (optional)${plan}`, "a long text");

    // One's own answer at the chat's end comes with the button that sends it.
    await open("");
    await into(page.getByRole("textbox", { name: /^Another answer to:/ }));
    const under = await transcript.evaluate((view) => {
      const [send] = view.querySelectorAll(".remote-card-form button[type=submit]");
      return Math.round(send.getBoundingClientRect().bottom - view.getBoundingClientRect().bottom);
    });
    assert.ok(under <= 0, `${at}: the button is ${under}px under the keyboard`);
  } catch (error) {
    await page.screenshot({ path: join(out, `${name}-form-${width}.png`) });
    throw error;
  } finally {
    await close(context);
  }
}

/**
 * The page opens in its computer's look and stays in it: from before its scripts have come, while
 * the pairings are read, and after. Nothing else is worn in between, as the phone goes light and
 * dark no more than when the computer follows it. Without a computer nothing is kept, and the page
 * follows the phone. What an older Ghost left has a theme in it, which says nothing any more.
 */
async function opensInLook(browser, name) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: "light",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  let scripts = true;
  await page.route("**/*", (route) => {
    const request = route.request();
    if (new URL(request.url()).hostname !== host) return route.abort();
    return request.resourceType() === "script" && !scripts ? route.abort() : route.continue();
  });
  // Its list, once the pairings are read: the computer's name, and nothing of what it would answer.
  const listed = page.locator(".remote-list-screen").getByText("Studio");
  const ground = () =>
    page.locator(".remote").evaluate((node) => getComputedStyle(node).backgroundColor);
  try {
    await page.goto(`${base}favicon.svg`);
    const pair = (look) =>
      page.evaluate(async (look) => {
        const key = await crypto.subtle.importKey("raw", new Uint8Array(32), "HKDF", false, [
          "deriveKey",
        ]);
        await new Promise((done, fail) => {
          const request = indexedDB.open("auracode-remote", 1);
          request.onupgradeneeded = () =>
            request.result.createObjectStore("hosts", { keyPath: "hostId" });
          request.onerror = () => fail(request.error);
          request.onsuccess = () => {
            const work = request.result.transaction("hosts", "readwrite");
            const store = work.objectStore("hosts");
            store.clear();
            if (look)
              store.put({
                hostId: "AAAAAAAAAAAAAAAAAAAAAA",
                hostName: "Studio",
                deviceId: "device",
                key,
                pairedAt: 1,
                look,
              });
            work.oncomplete = () => {
              request.result.close();
              done();
            };
          };
        });
      }, look);
    const kept = () => page.evaluate(() => localStorage.getItem("ghost-remote-look"));

    // The page once with its computer, which keeps the look, and again: every look it wears.
    await pair({ theme: "void", appearance: "dark" });
    await page.goto(`${base}remote`, { timeout: 45_000 });
    await listed.waitFor();
    assert.deepEqual(JSON.parse(await kept()), { appearance: "dark" });
    await page.evaluate(() =>
      localStorage.setItem("ghost-remote-look", '{"theme":"void","appearance":"dark"}'),
    );
    await page.addInitScript(() => {
      window.worn = [];
      const read = () => {
        const look = document.documentElement?.dataset.theme;
        if (document.querySelector(".remote") && window.worn.at(-1) !== look)
          window.worn.push(look);
        requestAnimationFrame(read);
      };
      read();
    });
    await page.reload();
    await listed.waitFor();
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => window.worn), ["dark"], `${name}: looks worn`);
    await barsBlend(page, "a computer's list");

    // Before the page's scripts, and in the phone's own light or dark where the computer follows it.
    scripts = false;
    await page.goto(`${base}remote`, { waitUntil: "commit" });
    await page.locator(".remote").waitFor();
    assert.equal(await ground(), "rgb(9, 9, 9)", `${name}: the first paint is the computer's`);
    scripts = true;
    await page.goto(`${base}favicon.svg`);
    await pair({ appearance: "system" });
    await page.goto(`${base}remote`);
    await listed.waitFor();
    await barsBlend(page, "a computer that follows the phone, light");
    assert.equal(await ground(), "rgb(255, 255, 255)");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await barsBlend(page, "a computer that follows the phone, dark");
    assert.equal(await ground(), "rgb(9, 9, 9)");

    // A light computer's page is light from its first paint, however dark the phone is.
    await page.goto(`${base}favicon.svg`);
    await pair({ appearance: "light" });
    await page.goto(`${base}remote`);
    await listed.waitFor();
    scripts = false;
    await page.goto(`${base}remote`, { waitUntil: "commit" });
    await page.locator(".remote").waitFor();
    assert.equal(await ground(), "rgb(255, 255, 255)", `${name}: a light computer, a dark phone`);
    scripts = true;

    // The computer is gone: the page follows the phone, and nothing is kept of the other.
    await page.goto(`${base}favicon.svg`);
    await pair(null);
    await page.goto(`${base}remote`);
    await page.getByRole("heading", { name: "Reach your computer from here." }).waitFor();
    assert.equal(await kept(), null);
    assert.equal(await ground(), "rgb(9, 9, 9)");
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
    assert.equal(await ground(), "rgb(255, 255, 255)");
  } finally {
    await close(context);
  }
}

/**
 * The sheets on the smallest phone and on one held on its side: every choice is in sight at once,
 * an agent's name is read whole, and a picture that was just added is not under the buttons.
 */
async function small(browser, name) {
  for (const [width, height] of [
    [320, 568],
    [568, 320],
    [667, 375],
    [844, 390],
  ]) {
    const at = `${name} ${width}x${height}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === host ? route.continue() : route.abort(),
    );
    try {
      await page.goto(`${base}remote?fixture&view=chat-idle`, { timeout: 45_000 });
      await page.getByRole("button", { name: "Model and agent" }).click();
      const choices = page.getByRole("dialog", { name: "Model and agent" });
      await choices.getByRole("combobox", { name: "Thinking" }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const held = await choices.evaluate((sheet) => ({
        hidden: sheet.scrollHeight - sheet.clientHeight,
        cut: [...sheet.querySelectorAll("select")].flatMap((field) => {
          const style = getComputedStyle(field);
          const pen = document.createElement("canvas").getContext("2d");
          pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const words = field.selectedOptions[0].text;
          const room =
            field.clientWidth -
            Number.parseFloat(style.paddingLeft) -
            Number.parseFloat(style.paddingRight);
          return pen.measureText(words).width > room ? [words] : [];
        }),
      }));
      assert.ok(held.hidden <= 1, `${at}: ${held.hidden}px of the choices are out of sight`);
      assert.deepEqual(held.cut, [], `${at}: a choice is cut`);

      await page.goto(`${base}remote?fixture`, { timeout: 45_000 });
      await page.getByRole("button", { name: "New chat" }).click();
      const start = page.getByRole("dialog", { name: "New chat" });
      await start
        .locator("input[type=file]")
        .setInputFiles(await pictures(["128x128.png", "128x128@2x.png"]));
      await start.getByRole("img").nth(1).waitFor();
      const sight = () =>
        start.evaluate((sheet) => {
          const foot = sheet.querySelector(".remote-dialog-actions").getBoundingClientRect();
          const last = sheet.querySelector(".remote-photos li:last-child").getBoundingClientRect();
          return Math.round(foot.top - last.bottom);
        });
      const deadline = Date.now() + 10_000;
      while ((await sight()) < 0 && Date.now() < deadline) await page.waitForTimeout(50);
      assert.ok((await sight()) >= 0, `${at}: an added picture is ${-(await sight())}px under`);
    } finally {
      await close(context);
    }
  }
}

try {
  const deadline = Date.now() + 45_000;
  for (let starts = 1; ; ) {
    // Two that start in the same moment trip over the types React Router writes here, on Windows.
    if (server.exitCode !== null) {
      if (starts === 3) throw new Error("The paired browser server stopped");
      starts += 1;
      server = serve();
    }
    try {
      if ((await fetch(base, { signal: AbortSignal.timeout(5000) })).ok) break;
    } catch {
      // Waiting for the dev server to bind.
    }
    if (Date.now() > deadline) throw new Error("The paired browser server did not start");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const checks = (name) => [
    ...[["light", false], ["dark", false], ...(name === "chromium" ? [["dark", true]] : [])].map(
      ([appearance, still]) => [
        `${appearance}${still ? ", still" : ""}`,
        (browser) => inspect(browser, name, appearance, still),
      ],
    ),
    ["small", (browser) => small(browser, name)],
    ["shows a whole request", (browser) => asksWhole(browser, name)],
    ["breaks long words", (browser) => longWords(browser, name)],
    ["keeps its end", (browser) => keepsItsEnd(browser, name)],
    ...FORMS.map((phone) => [
      `fills in a form at ${phone.width}x${phone.height}`,
      (browser) => fillsInForm(browser, name, phone),
    ]),
    ["opens in its look", (browser) => opensInLook(browser, name)],
    // What it offers round the computer (remote-offers.mjs).
    ...Object.entries({ notifications, question, installed, unreachable }).flatMap(
      ([what, check]) =>
        ["light", "dark"].map((appearance) => [
          `${what}, ${appearance}`,
          (browser) => check({ browser, name, base, out }, appearance),
        ]),
    ),
    ["goes back", (browser) => back({ browser, name, base, out })],
  ];
  // Each has a browser of its own: in a busy Firefox a touch in one window now and then swallows the
  // press of the mouse in another. On CI's Macs, with four cores, sixteen at once were too many: a
  // page had not come back half a minute after it was asked for again.
  const every = asked.flatMap((name) => checks(name).map((check) => [name, ...check]));
  await fewAtOnce(every, async ([name, what, check]) => {
    const browser = await engines[name].launch();
    try {
      await check(browser);
    } finally {
      await browser.close();
    }
    console.log(`Remote chat: ${name} ${what} passed`);
  });
} finally {
  server.kill();
}
