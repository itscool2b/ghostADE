/**
 * What goes on without the person, in the production components on synthetic data (docs/agent-accounts.md):
 * the card of a chat that a usage limit stopped (`?preview=queue-limited&limit=…`, limitFixture.ts).
 * "Go on at …" is one press and says when, the sidebar's row, a folded project and the rail show the
 * clock, Cancel takes it back with the keyboard still on it, Go on now sends what waits, a time that
 * comes while it is looked at turns into Go on now, and an agent that did not say when offers nothing
 * Ghost could not keep. Chromium and WebKit, light and dark, at the app's smallest window. No native
 * call is made.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder, { settled } from "./audit.mjs";
import { takeClock } from "./clock.mjs";
import { checkEngines } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const images = resolve(app, "../../target/goes-on-browser");
const server = await previewServer();
const origin = server.url;

const axe = async (page, include) => {
  await settled(page);
  const { violations } = await new AxeBuilder({ page }).include(include).analyze();
  assert.deepEqual(
    violations.map((violation) => `${violation.id}: ${violation.nodes[0]?.target}`),
    [],
  );
};
const text = async (locator) => ((await locator.textContent()) ?? "").replace(/\s+/g, " ").trim();

/** Nothing of the card is wider than the card, and all of it stands above the message box. */
async function fits(page) {
  const wrong = await page.getByTestId("usage-limit-card").evaluate((card) => {
    const box = card.getBoundingClientRect();
    const composer = document.querySelector(".chat-composer").getBoundingClientRect();
    const out = [...card.querySelectorAll("button, p, span")].filter((part) => {
      const at = part.getBoundingClientRect();
      return at.width > 0 && (at.left < box.left - 0.5 || at.right > box.right + 0.5);
    });
    return [
      ...out.map((part) => `${part.textContent} stands out of its card`),
      ...(box.top < 0 || box.bottom > composer.top + 0.5 ? ["the card is not whole"] : []),
    ];
  });
  assert.deepEqual(wrong, []);
}

/** Opens the chat with what its limit came to. */
async function open(page, limit, more = "") {
  await page.goto(`${origin}/?preview=queue-limited&agents=lineup&limit=${limit}${more}`);
  await page.locator('[data-test-phase="live"]').waitFor();
  const card = page.getByTestId("usage-limit-card");
  await card.waitFor();
  return {
    card,
    words: card.locator(".chat-limit-text"),
    note: card.locator(".chat-limit-note"),
    filled: card.locator(".g-button-primary"),
    wait: card.getByTestId("usage-limit-wait"),
    now: card.getByTestId("usage-limit-now"),
    cancel: card.getByTestId("usage-limit-cancel"),
  };
}
const calls = (page) => page.evaluate(() => window.queuePreview.calls());

async function afterALimit(page, shot) {
  // Waiting is the one filled answer where nothing else gets on sooner. One press, and the card says
  // when, in the words of the sidebar's clock.
  const alone = await open(page, "alone");
  assert.equal(await alone.filled.count(), 1, "one filled answer");
  assert.equal(await alone.filled.getAttribute("data-testid"), "usage-limit-wait");
  const time = (await text(alone.wait)).replace(/^Go on /, "");
  assert.match(time, /^(?:tomorrow )?at \d{1,2}:\d{2}(?: [AP]M)?$/u);
  const row = page.locator('[data-testid="chat-row"][data-test-chat-id="preview"]');
  assert.equal(await row.getByTestId("goes-on-mark").count(), 0, "nothing is planned yet");
  await fits(page);
  await axe(page, ".chat-dock");
  await alone.wait.focus();
  await page.keyboard.press("Enter");
  await alone.cancel.waitFor();
  assert.deepEqual(await calls(page), ["goOnAfterLimit:true"]);
  assert.equal(await text(alone.words), `Goes on ${time} and picks up where it stopped.`);
  assert.equal(await alone.filled.count(), 0, "a chat that goes on by itself asks for nothing");
  assert.deepEqual(
    await alone.card.locator("button").evaluateAll((all) => all.map((one) => one.dataset.testid)),
    ["usage-limit-now", "usage-limit-cancel", "usage-limit-agent"],
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute("data-testid")),
    "usage-limit-cancel",
    "the keyboard is on the button that takes it back",
  );
  await row.getByRole("img", { name: `Goes on ${time}` }).waitFor();
  assert.match(await row.getAttribute("aria-description"), new RegExp(`Goes on ${time}`, "u"));
  await fits(page);
  await axe(page, ".chat-dock");
  await axe(page, ".chat-sidebar");
  await shot("planned");

  // Taken back: the card offers it again, and the clock is gone.
  await page.keyboard.press("Enter");
  await alone.wait.waitFor();
  assert.deepEqual(await calls(page), ["goOnAfterLimit:true", "goOnAfterLimit:false"]);
  await row.getByTestId("goes-on-mark").waitFor({ state: "detached" });

  // A double click asks once: its second press does not take back what the first one asked for.
  await alone.wait.dblclick();
  await alone.cancel.waitFor();
  assert.deepEqual((await calls(page)).slice(2), ["goOnAfterLimit:true"]);

  // Go on now, whatever was planned: what waits first goes, and the limit's card goes with it.
  await alone.now.click();
  await alone.card.waitFor({ state: "detached" });
  assert.deepEqual((await calls(page)).slice(3), ["resumeQueue"]);
  assert.equal(await page.getByTestId("queued-prompt").count(), 1);
  assert.equal(await row.getByTestId("goes-on-mark").count(), 0);

  // An account with room gets on now, so it is the filled answer and waiting stands beside it. A
  // limit that lasts for days is another agent's.
  const room = await open(page, "soon");
  assert.equal(await text(room.filled), "Continue on Work");
  await room.wait.waitFor();
  const days = await open(page, "days");
  assert.equal(await text(days.filled), "Continue with Codex");
  assert.match(await text(days.wait), /^Go on \w+day at 9:02(?: AM)?$/u);
  await fits(page);

  // Another of the account's limits outlasts the one the agent named, and the card says so.
  const later = await open(page, "later");
  assert.equal(await text(later.note), "Another limit of this account lasts until then.");
  await fits(page);

  // The agent did not say when: nothing is offered that Ghost could not keep.
  const unknown = await open(page, "unknown");
  assert.equal(await unknown.wait.count(), 0);
  assert.equal(await unknown.now.count(), 0);
  assert.equal(
    await text(unknown.note),
    "Claude Code did not say when the limit ends, so this chat cannot go on by itself.",
  );
  await axe(page, ".chat-dock");
  await shot("unknown");

  // The limit is over; what was held is on its way; the agent did not start for it.
  const over = await open(page, "over");
  assert.equal(await text(over.filled), "Go on now");
  assert.equal(
    await text(over.words),
    "The limit is over. Go on, and Claude Code picks up where it stopped.",
  );
  const going = await open(page, "going");
  assert.equal(await text(going.card), "Going on where it stopped…");
  assert.equal(await going.card.getByRole("status").count(), 1);
  const failed = await open(page, "failed");
  assert.equal(await text(failed.filled), "Retry");
  await fits(page);
  await failed.filled.click();
  await page.getByTestId("usage-limit-going").waitFor();
  assert.deepEqual(await calls(page), ["start"]);

  // A press that is refused says why, and the way on is still there.
  const refused = await open(page, "refused");
  await refused.wait.click();
  assert.equal(
    await text(refused.card.getByRole("alert")),
    "This chat does not wait for a usage limit any more.",
  );
  assert.equal(await refused.wait.isEnabled(), true);
  await fits(page);
  await axe(page, ".chat-dock");
}

/** The clock where a chat's state shows without its row: a folded project, and the rail. */
async function whereRowsAreFolded(page, shot) {
  await page.goto(`${origin}/?preview=settled&sidebar=busy`);
  await page.locator('[data-test-phase="live"]').waitFor();
  const waits = page.locator('[data-testid="chat-row"][data-test-chat-id="busy-limit"]');
  await waits.getByTestId("goes-on-mark").waitFor();
  const words = await waits.getByTestId("goes-on-mark").getAttribute("aria-label");
  assert.match(words, /^Goes on (?:tomorrow )?at /u);
  await shot("sidebar");
  await page.goto(`${origin}/?preview=settled&sidebar=busy&collapsed`);
  const rail = page.locator('[data-testid="rail-chat"][data-test-chat-id="busy-limit"]');
  await rail.getByTestId("goes-on-mark").waitFor();
  assert.equal(
    await rail.getAttribute("aria-label"),
    `Move every setting to one page, Codex, ${words.toLowerCase()}`,
  );
  await axe(page, ".chat-sidebar");
  await shot("rail");
}

/** The time comes while the card is looked at: it offers Go on now by itself. */
async function asTimePasses(browser, theme, errors) {
  const context = await browser.newContext({
    viewport: { width: 960, height: 640 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    patience(page);
    uncaught(page, errors);
    await takeClock(page);
    const card = await open(page, "alone");
    await card.wait.waitFor();
    await page.clock.runFor(3 * 60 * 60 * 1000);
    await card.now.waitFor();
    assert.equal(await card.wait.count(), 0);
    assert.equal(await card.filled.getAttribute("data-testid"), "usage-limit-now");
  } finally {
    await context.close();
  }
}

try {
  await mkdir(images, { recursive: true });
  for (const [engine, launcher] of checkEngines()) {
    const browser = await launcher.launch({ headless: true });
    try {
      for (const theme of ["light", "dark"]) {
        const context = await browser.newContext({
          viewport: { width: 960, height: 640 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        const page = await context.newPage();
        patience(page);
        await page.route("**/*", (route) =>
          new URL(route.request().url()).hostname === "127.0.0.1"
            ? route.continue()
            : route.abort(),
        );
        const errors = [];
        uncaught(page, errors);
        const shot = (name) =>
          page.screenshot({ path: resolve(images, `${engine}-${theme}-${name}.png`) });
        await afterALimit(page, shot);
        await whereRowsAreFolded(page, shot);
        await context.close();
        await asTimePasses(browser, theme, errors);
        assert.deepEqual(errors, []);
        console.log(`${engine} ${theme}: a chat goes on after its limit`);
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
