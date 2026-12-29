/**
 * Agent update notices in the real chat screen's notifications panel (`?preview=agent-updates`),
 * behind the sidebar's bell. Installs nothing.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import AxeBuilder from "./audit.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

/** Updates started from now on run until `letGo`, so a check sees them running however slow it is. */
const hold = (page) =>
  page.evaluate(() => {
    window.heldUpdates = [];
  });
const letGo = (page) =>
  page.evaluate(() => {
    const held = window.heldUpdates ?? [];
    window.heldUpdates = undefined;
    for (const go of held) go();
  });

export async function checkAgentUpdates(browser, url, out, engine) {
  for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      patience(page);
      const errors = [];
      uncaught(page, errors);
      const notice = (agent) =>
        page.locator(`[data-testid="agent-update-banner"][data-agent="${agent}"]`);
      const bell = page.locator(".chat-inbox > summary");
      const attention = () => page.getByTestId("notifications-bell").getAttribute("data-attention");
      const panel = page.getByRole("region", { name: "Notifications", exact: true });
      const open = async (query = "") => {
        await page.goto(`${url}/?preview=agent-updates&theme=${theme}${query}`);
        await bell.waitFor();
        await bell.click();
        await notice("claude").waitFor();
      };

      // A copy that never accepted the Terms of Service and Privacy Policy is shown them once, with
      // both links, until OK; a reload after OK shows nothing.
      await page.goto(`${url}/?preview=agent-updates&theme=${theme}&legal=new`);
      const legal = page.getByTestId("legal-banner");
      await legal.waitFor();
      assert.match(await legal.textContent(), /Ghost has Terms of Service and a Privacy Policy/);
      assert.equal(
        await legal.getByRole("link", { name: "Privacy Policy" }).getAttribute("href"),
        "https://onghost.dev/privacy",
      );
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-legal.png`) });
      // The stack scrolls, and what scrolls cuts off at its own box: the card's shadow has its room
      // in there, and what lies under that room can still be pressed while the card is pointed at.
      const card = await legal.boundingBox();
      const inStack = (x, y) =>
        page.evaluate(
          ([left, top]) => !!document.elementFromPoint(left, top)?.closest(".ui-toasts"),
          [x, y],
        );
      assert.deepEqual(
        await legal.evaluate((own) => {
          const at = own.getBoundingClientRect();
          const box = own.parentElement.getBoundingClientRect();
          return [
            at.top - box.top,
            box.right - at.right,
            box.bottom - at.bottom,
            at.left - box.left,
          ];
        }),
        [12, 16, 48, 32],
        "a notice's shadow has room above, right, below and left of it",
      );
      await page.mouse.move(card.x + 60, card.y + 20);
      assert.equal(await inStack(card.x + 60, card.y + 20), true, "the notice takes the pointer");
      assert.equal(await inStack(card.x + 60, card.y + card.height + 24), false, "only the notice");
      // Four of them: folded to one until pointed at, open all the way from one to the next, and
      // each as tall as it needs to be where they do not fit, so that they scroll.
      const shown = () =>
        legal.evaluateAll((all) => all.map((own) => own.getBoundingClientRect().height));
      await page.mouse.move(card.x - 200, card.y + 300);
      await legal.evaluate((own) => {
        for (let more = 0; more < 3; more += 1) own.after(own.cloneNode(true));
      });
      assert.deepEqual(await shown(), [card.height, 0, 0, 0], "the others wait behind the first");
      for (const way of [20, card.height - 2, card.height + 4, card.height + 20]) {
        await page.mouse.move(card.x + 60, card.y + way);
        assert.deepEqual(await shown(), Array(4).fill(card.height), `open ${way}px down`);
      }
      const { width, height } = page.viewportSize();
      await page.setViewportSize({ width, height: 420 });
      assert.deepEqual(await shown(), Array(4).fill(card.height), "none is squashed");
      await page.setViewportSize({ width, height });
      await legal.evaluateAll((all) => {
        for (const more of all.slice(1)) more.remove();
      });
      await legal.getByRole("button", { name: "OK" }).click();
      await legal.waitFor({ state: "detached" });
      assert.equal(
        await page.evaluate(() => localStorage.getItem("o7.legal.accepted")),
        "2026-11-29",
      );

      // New releases wait behind the bell: nothing floats over the pane, the bell has its dot.
      await page.goto(`${url}/?preview=agent-updates&theme=${theme}`);
      // The panel draws its notices with its first opening, so until then the bell alone says how
      // many there are. Update all acts on the others: it is never counted as news.
      await page.locator('[aria-label="Notifications, 6, 6 new"]').waitFor();
      assert.equal(await page.locator(".ui-toasts").count(), 0, "no update floats over the pane");
      assert.equal(await notice("claude").count(), 0, "the notices wait in the panel");
      assert.equal(await attention(), "new");
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-bell.png`) });
      await bell.click();
      await notice("claude").waitFor();
      assert.equal(await page.getByTestId("agent-update-banner").count(), 6, "all six, at once");
      // Opening the panel counts them as seen.
      await page.waitForFunction(
        () =>
          !document
            .querySelector('[data-testid="notifications-bell"]')
            ?.hasAttribute("data-attention"),
      );
      assert.equal(await bell.getAttribute("aria-label"), "Notifications, 6");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await open();
      assert.equal(
        await page.getByTestId("agent-update-banner").count(),
        6,
        "up-to-date agents stay quiet",
      );
      // Four can update now: one row starts them all, first in the panel.
      const all = page.getByTestId("agent-update-all");
      await all.getByText("4 agent updates are available", { exact: true }).waitFor();
      assert.equal(
        await page.locator(".chat-inbox-list > li").first().getAttribute("data-testid"),
        "agent-update-all",
      );
      await notice("claude")
        .getByText("Claude Code 2.1.400 is available", { exact: true })
        .waitFor();
      // Another tool owns Codex's installation: its reason, and the way to Settings > Agents.
      // The reason arrives with the installation's check, after the notice itself.
      await notice("codex")
        .getByText(/Homebrew manages this installation/)
        .waitFor();
      assert.equal(
        await notice("codex").getByRole("button", { name: "Update", exact: true }).count(),
        0,
      );
      assert.match(await notice("codex").textContent(), /Homebrew manages this installation/);
      await notice("codex").getByRole("button", { name: "Agents settings" }).click();
      assert.equal(await page.evaluate(() => "openedAgents" in document.body.dataset), true);
      // Cursor's chat is working: its update waits rather than replacing files under a turn.
      assert.match(await notice("cursor").textContent(), /Update once its working chat finishes\./);
      assert.equal(
        await notice("cursor").getByRole("button", { name: "Update", exact: true }).count(),
        0,
      );
      assert.deepEqual(
        (await new AxeBuilder({ page }).include(".chat-inbox").analyze()).violations,
        [],
      );
      // The panel rises from the bell at the foot of the sidebar and stays inside the window.
      const box = await page.locator(".chat-inbox > .chat-popover-panel").boundingBox();
      const trigger = await bell.boundingBox();
      assert.ok(box && trigger, "the panel and the bell are on screen");
      assert.ok(box.y + box.height <= trigger.y, "the panel opens above the bell");
      assert.ok(box.y >= 0 && box.x >= 0 && box.x + box.width <= 1280, "the panel fits the window");
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-notices.png`) });

      // X hides a notice for this run of Ghost only.
      await notice("cursor")
        .getByRole("button", { name: "Dismiss the Cursor update notice" })
        .click();
      assert.equal(await notice("cursor").count(), 0);
      // Update, by keyboard: the row reads as updating while every other notice stays (owner,
      // 5 December 2026: "whenever I update one, like all the notifications disappear"), then
      // says it updated. The keyboard stays in the panel throughout.
      await hold(page);
      await notice("claude").getByRole("button", { name: "Update", exact: true }).focus();
      await page.keyboard.press("Enter");
      await notice("claude").getByRole("button", { name: "Updating…" }).waitFor();
      assert.equal(
        await page.evaluate(() => document.activeElement?.textContent),
        "Updating…",
        "the keyboard stays on the button it pressed",
      );
      for (const other of ["codex", "grok", "pi", "opencode"])
        assert.equal(await notice(other).count(), 1, `${other}'s notice stays while one updates`);
      await letGo(page);
      await notice("claude").getByText("Claude Code updated to 2.1.400", { exact: true }).waitFor();
      await notice("claude").getByText("From 2.1.310.", { exact: true }).waitFor();
      for (const other of ["codex", "grok", "pi", "opencode"])
        assert.equal(await notice(other).count(), 1, `${other}'s notice stays after one updated`);
      assert.equal(
        await page.evaluate(
          () =>
            document.activeElement !== document.body &&
            document.querySelector(".chat-inbox-list")?.contains(document.activeElement),
        ),
        true,
        "a row that changed under the keyboard leaves it in the panel",
      );
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-updated.png`) });
      // Closing the panel puts the finished update away; the rest wait as they were.
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await bell.click();
      await notice("grok").waitFor();
      assert.equal(await notice("claude").count(), 0, "a seen finished update goes");
      assert.equal(await notice("codex").count(), 1);

      // Two at once: Claude Code and Grok Build update side by side; Pi and OpenCode share one
      // npm folder, so OpenCode waits for Pi instead of failing.
      await open();
      await hold(page);
      await all.getByRole("button", { name: "Update all" }).click();
      await notice("claude").getByRole("button", { name: "Updating…" }).waitFor();
      await notice("grok").getByRole("button", { name: "Updating…" }).waitFor();
      await notice("pi").getByRole("button", { name: "Updating…" }).waitFor();
      await notice("opencode").getByRole("button", { name: "Waiting…" }).waitFor();
      await notice("opencode")
        .getByText("Starts when the Pi update finishes.", { exact: false })
        .waitFor();
      assert.equal(await all.count(), 0, "Update all goes once nothing more can start");
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-concurrent.png`) });
      await letGo(page);
      for (const [agent, title] of [
        ["claude", "Claude Code updated to 2.1.400"],
        ["grok", "Grok Build updated to 0.1.42"],
        ["pi", "Pi updated to 0.10.1"],
        ["opencode", "OpenCode updated to 1.0.4"],
      ])
        await notice(agent).getByText(title, { exact: true }).waitFor();
      assert.equal(await notice("codex").count(), 1);
      assert.equal(await attention(), null, "finished updates are news, not trouble");

      // A restart shows the dismissed notice again, as the agent is still not updated.
      await open();
      await notice("cursor").waitFor();

      // A failed update says why and offers its command in Ghost's terminal, where its
      // output shows; once that passes and the sheet closes, the notice goes.
      await open("&case=fail");
      await notice("claude").getByRole("button", { name: "Update", exact: true }).click();
      await notice("claude").getByRole("alert").filter({ hasText: "The update failed" }).waitFor();
      // A failed update turns the bell red until it is settled, open panel or not.
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="notifications-bell"]')?.dataset.attention ===
          "error",
      );
      await notice("claude").getByRole("button", { name: "Run in terminal" }).click();
      const sheet = page.getByRole("dialog", { name: "Update Claude Code" });
      await sheet.waitFor();
      await sheet
        .getByText("The update finished. Ghost checks the new version when you close this.")
        .waitFor();
      assert.equal(await notice("claude").count(), 1, "the notice waits while the output is read");
      await sheet.getByRole("button", { name: "Close update terminal" }).click();
      await notice("claude").waitFor({ state: "detached" });
      assert.notEqual(await attention(), "error", "a settled failure leaves the bell");
      // Try again can succeed too.
      await open("&case=fail");
      await notice("claude").getByRole("button", { name: "Update", exact: true }).click();
      await notice("claude").getByRole("alert").filter({ hasText: "The update failed" }).waitFor();
      await notice("claude").getByRole("button", { name: "Try again" }).click();
      await notice("claude").getByText("Claude Code updated to 2.1.400", { exact: true }).waitFor();
      assert.notEqual(
        await attention(),
        "error",
        "an update that passed on a second try settles it",
      );

      // An update that finished while detection still finds the old version says so.
      await open("&case=unchanged");
      await notice("claude").getByRole("button", { name: "Update", exact: true }).click();
      await notice("claude")
        .getByText(/still finds 2\.1\.310 at .*claude\.exe/)
        .waitFor();
      assert.equal(
        await notice("claude")
          .getByRole("button", { name: /^(Update|Updating…|Try again)$/ })
          .count(),
        0,
      );
      await notice("claude").getByRole("button", { name: "Agents settings" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
}

/**
 * The same update from the Agents page (`?preview=agents`), where Claude Code, first in the list,
 * stands open beside it: Update waits for the agent's working chats, says what the version did,
 * and keeps what the updater printed one line away.
 */
export async function checkAgentRows(browser, url, out, engine) {
  for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      patience(page);
      const errors = [];
      uncaught(page, errors);
      // The agent open beside the list: its head, what its actions said and its details.
      const row = page.getByRole("tabpanel", { name: /^Claude Code,/ });
      const update = row.getByRole("button", { name: "Update Claude Code" });
      const printed = row.locator("details.agent-row-output");

      // Two of its chats have a turn under way: Update is there, off, and the line says why.
      await page.goto(`${url}/?preview=agents&working=2&theme=${theme}`);
      await row.getByText("Update once its 2 working chats finish.", { exact: false }).waitFor();
      assert.equal(await update.isDisabled(), true);
      await row.getByRole("button", { name: "Claude Code actions" }).click();
      assert.equal(await page.getByRole("menuitem", { name: "Update", exact: true }).count(), 0);
      await page.keyboard.press("Escape");

      // A failed update: the reason in red, its command one press away in Ghost's terminal, and
      // the command's own words folded under it.
      await page.goto(`${url}/?preview=agents&update=fail&theme=${theme}`);
      await update.click();
      const told = row.getByTestId("agent-update-note");
      await told
        .getByText("The update failed. The vendor's command failed with exit code 1.")
        .waitFor();
      assert.equal(await told.getAttribute("data-error"), "true");
      await told.getByRole("button", { name: "Run in terminal" }).waitFor();
      assert.equal(await printed.evaluate((node) => node.open), false);
      await printed.getByText("What the updater printed").click();
      const text = await printed.locator("pre").textContent();
      assert.match(text, /^npm error code EBUSY\n/);
      assert.match(text, /resource busy or locked$/);
      assert.deepEqual(
        (await new AxeBuilder({ page }).include(".agents-split").analyze()).violations,
        [],
      );
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-row-failed.png`) });

      // An update that worked says the version it reached, with its output as available. Pressed
      // from the keyboard, it keeps the keyboard in the row when Update goes.
      await page.goto(`${url}/?preview=agents&theme=${theme}`);
      await hold(page);
      await update.focus();
      await page.keyboard.press("Enter");
      await row
        .getByRole("button", { name: "Update Claude Code" })
        .getByText("Updating…")
        .waitFor();
      await letGo(page);
      await row.getByRole("status").getByText("Updated to 2.1.314.").waitFor();
      assert.equal(
        await page.evaluate(() => document.activeElement?.className),
        "agent-row-toggle",
        "the keyboard lands on the row once Update goes",
      );
      await printed.getByText("What the updater printed").click();
      assert.equal(await printed.locator("pre").textContent(), "changed 1 package in 4s");
      assert.equal(await update.count(), 0, "an updated agent still offered Update");
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { checkEngines } = await import("./engines.mjs");
  const out = fileURLToPath(new URL("../../../target/agent-updates-browser/", import.meta.url));
  await mkdir(out, { recursive: true });
  for (const [engine, browserType] of checkEngines()) {
    const browser = await browserType.launch();
    try {
      await checkAgentUpdates(browser, await previewUrl(), out, engine);
      console.log(
        `${engine}: agent update notices, their edge cases and dismissal passed in both appearances`,
      );
      await checkAgentRows(browser, await previewUrl(), out, engine);
      console.log(
        `${engine}: the Agents row waits for working chats and shows the updater's output`,
      );
    } finally {
      await browser.close();
    }
  }
}
