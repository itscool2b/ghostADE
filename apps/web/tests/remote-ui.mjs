// The paired browser's presentation over a synthetic host. No native profile or live relay.
// Chromium and WebKit, or the engines named: node tests/remote-ui.mjs firefox
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { chromium, firefox, webkit } from "playwright";
import { fewAtOnce } from "../../desktop/scripts/lanes.mjs";
import { CHOICES, REQUESTS } from "../../desktop/src/dev/requests.ts";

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
const base = `http://${host}:1493/`;
// React Router's development plugins can keep Node alive after Vite closes. Give the
// fixture its own process, like the desktop suite, and stop only that process on exit.
const require = createRequire(import.meta.url);
const vite = join(dirname(require.resolve("vite/package.json")), "bin/vite.js");
const server = spawn(process.execPath, [vite, "--host", host, "--port", "1493", "--strictPort"], {
  cwd: web,
  windowsHide: true,
  stdio: ["ignore", "inherit", "inherit"],
});

/** The colour of one dot of a page's picture, as its styles write one. */
async function dot(page, x, y) {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  const parts = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12)
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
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

async function inspect(browser, name, theme, appearance) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: theme === "obsidian" ? "reduce" : "no-preference",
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
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
    );
    await page.screenshot({
      path: join(out, `${name}-${theme}-${appearance}-${state}.png`),
      animations: "disabled",
    });
  };
  const open = async (view) => {
    await page.goto(
      `${base}remote?fixture&view=chat-${view}&theme=${theme}&appearance=${appearance}`,
      { timeout: 45_000 },
    );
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
    // Before anything is paired: Ghost's own theme, as light or as dark as the phone is, whatever
    // theme a computer would bring.
    await page.goto(`${base}remote?fixture&view=unpaired`, { timeout: 45_000 });
    await page.getByRole("heading", { name: "Reach your computer from here." }).waitFor();
    assert.equal(await page.getByRole("link", { name: "Ghost ADE" }).getAttribute("href"), "/");
    assert.equal(
      await page.locator(".remote").evaluate((node) => getComputedStyle(node).backgroundColor),
      appearance === "light" ? "rgb(255, 255, 255)" : "rgb(8, 9, 11)",
    );
    await shot("unpaired");
    await barsBlend(page, "unpaired");

    // The list, a sheet that rises and goes back down, and a chat that comes in and goes back.
    await page.goto(`${base}remote?fixture&theme=${theme}&appearance=${appearance}`);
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
      "Send wears the theme's mark",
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
    await context.close();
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
    await page.setViewportSize({ width: 320, height: 568 });
    const small = await question.locator("summary > span").evaluate((line) => ({
      shown: Math.round(line.clientHeight / Number.parseFloat(getComputedStyle(line).lineHeight)),
      cut: line.scrollHeight > line.clientHeight,
    }));
    assert.deepEqual(
      small,
      { shown: 3, cut: true },
      "an answered question's line on a small phone",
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
    await context.close();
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
      ["chat-asking&ask=script", ".remote-card-title", ".remote-asked dd", ".remote-asked dt"],
      ["chat-asking", ".remote-card-actions .g-button"],
      ["chat-error", ".remote-failure strong"],
    ]) {
      await page.goto(`${base}remote?fixture&view=${view}`, { timeout: 45_000 });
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
    await page.close();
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
    await page.getByRole("textbox", { name: "Message" }).fill("One more thing.");
    await page.getByRole("button", { name: "Send" }).click();
    await atItsEnd("a message sent from under an open part");
    await page.goto(`${base}remote?fixture&view=chat-answered`, { timeout: 45_000 });
    await work.waitFor();
    await keyboard(true);
    await atItsEnd("the keyboard comes");
    await page.locator(".remote-transcript").evaluate((node) => node.scrollTo(0, 0));
    await page.getByRole("button", { name: "Latest" }).waitFor();
    await page.getByRole("textbox", { name: "Message" }).fill("One more thing.");
    await page.getByRole("button", { name: "Send" }).click();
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
    await context.close();
  }
}

/**
 * The page opens in its computer's look and stays in it: from before its scripts have come, while
 * the pairings are read, and after. Nothing else is worn in between, as the phone goes light and
 * dark no more than when the computer follows it. Without a computer nothing is kept.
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
    assert.deepEqual(JSON.parse(await kept()), { theme: "void", appearance: "dark" });
    await page.addInitScript(() => {
      window.worn = [];
      const read = () => {
        const { palette, theme } = document.documentElement?.dataset ?? {};
        const look = `${palette} ${theme}`;
        if (palette && window.worn.at(-1) !== look) window.worn.push(look);
        requestAnimationFrame(read);
      };
      read();
    });
    await page.reload();
    await listed.waitFor();
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => window.worn), ["void dark"], `${name}: looks worn`);
    await barsBlend(page, "a computer's list");

    // Before the page's scripts, and in the phone's own light or dark where the computer follows it.
    scripts = false;
    await page.goto(`${base}remote`, { waitUntil: "commit" });
    await page.locator(".remote").waitFor();
    assert.equal(await ground(), "rgb(0, 0, 0)", `${name}: the first paint is the computer's`);
    scripts = true;
    await page.goto(`${base}favicon.svg`);
    await pair({ theme: "void", appearance: "system" });
    await page.goto(`${base}remote`);
    await listed.waitFor();
    await barsBlend(page, "a computer that follows the phone, light");
    assert.equal(await ground(), "rgb(255, 255, 255)");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await barsBlend(page, "a computer that follows the phone, dark");
    assert.equal(await ground(), "rgb(0, 0, 0)");

    // The computer is gone: Ghost's own look, and nothing kept of the other.
    await page.goto(`${base}favicon.svg`);
    await pair(null);
    await page.goto(`${base}remote`);
    await page.getByRole("heading", { name: "Reach your computer from here." }).waitFor();
    assert.equal(await kept(), null);
    assert.equal(await ground(), "rgb(8, 9, 11)");
  } finally {
    await context.close();
  }
}

/**
 * The sheets on the smallest phone and on one held on its side: every choice is in sight at once,
 * an agent's name is read whole, and a picture that was just added is not under the buttons.
 */
async function small(browser, name) {
  for (const [width, height] of [
    [320, 568],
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
      await context.close();
    }
  }
}

try {
  const deadline = Date.now() + 45_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error("The paired browser server stopped");
    try {
      if ((await fetch(base, { signal: AbortSignal.timeout(5000) })).ok) break;
    } catch {
      // Waiting for the dev server to bind.
    }
    if (Date.now() > deadline) throw new Error("The paired browser server did not start");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const browsers = await Promise.all(asked.map((name) => engines[name].launch()));
  try {
    const checks = asked.flatMap((name, index) => [
      ...(name === "chromium" ? ["aura", "obsidian", "claude"] : ["aura"]).flatMap((theme) =>
        ["dark", "light"].map((appearance) => [
          `${name} ${theme} ${appearance}`,
          () => inspect(browsers[index], name, theme, appearance),
        ]),
      ),
      [`${name} small`, () => small(browsers[index], name)],
      [`${name} shows a whole request`, () => asksWhole(browsers[index], name)],
      [`${name} breaks long words`, () => longWords(browsers[index], name)],
      [`${name} keeps its end`, () => keepsItsEnd(browsers[index], name)],
      [`${name} opens in its look`, () => opensInLook(browsers[index], name)],
    ]);
    // Each has a window of its own. On CI's Macs, with four cores, sixteen at once were too many: a
    // page had not come back half a minute after it was asked for again.
    await fewAtOnce(checks, async ([what, check]) => {
      await check();
      console.log(`Remote chat: ${what} passed`);
    });
  } finally {
    await Promise.all(browsers.map((browser) => browser.close()));
  }
} finally {
  server.kill();
}
