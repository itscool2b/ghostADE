/** Browser-only steering checks. No agents, native commands or paid prompts. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import AxeBuilder, { settled } from "./audit.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

/**
 * The queue while a turn runs: Send now goes into the turn of an agent that reads it there and
 * stops nothing; with any other the button is Stop and send, and says what it ends.
 */
async function queueActions(page, { url, open, outcome, asked, looks, nothing, delivery }) {
  const row = page.getByTestId("queued-prompt");
  const reason = page.getByTestId("queue-reason");
  /** The button's words, and the line a screen reader reads after them. */
  const says = (id) =>
    page.getByTestId(id).evaluate((button) => ({
      words: button.textContent,
      tip: button.title,
      line: document.getElementById(button.getAttribute("aria-describedby"))?.textContent ?? null,
    }));
  const first = "Also add the changelog entry for the sidebar change";

  await open("&queued=2");
  await reason.getByText("Claude Code is still working").waitFor();
  assert.deepEqual(await says("queue-send-now"), {
    words: "Send now",
    tip: "Goes into the running turn. Nothing stops.",
    line: "Sent now, it goes into the running turn. Nothing stops.",
  });
  await looks("send-now");
  // By keyboard, as with any button.
  await page.getByTestId("queue-send-now").focus();
  await page.keyboard.press("Enter");
  await delivery("pending").waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="queued-prompt"]').length === 1,
  );
  assert.equal(await page.getByText(first, { exact: true }).count(), 1, "it stands in the turn");
  await outcome("Accept");
  await delivery("accepted").waitFor();
  assert.equal(await row.count(), 1);
  assert.deepEqual(await asked(), { ...nothing, sendNow: ["waiting-1"] });

  // The turn did not take it: it is first again, not held, and its row says why.
  await open("&queued=2");
  await page.getByTestId("queue-send-now").click();
  await delivery("pending").waitFor();
  await outcome("Reject");
  const refused = row.first();
  await refused.getByTestId("queued-error").waitFor();
  assert.match((await refused.textContent()) ?? "", new RegExp(first));
  assert.match(
    (await refused.getByTestId("queued-error").textContent()) ?? "",
    /^Claude Code did not take this message into its turn, so it is first in the queue\./,
  );
  assert.equal(await refused.getAttribute("data-test-held"), "false");
  assert.equal(await row.count(), 2);
  assert.equal(await page.getByText(first, { exact: true }).count(), 1, "it stands in one place");
  assert.deepEqual((await asked()).interrupts, 0);
  await looks("send-now-refused");
  // Once it goes, what was said of it goes too.
  await page.getByTestId("queue-send-now").click();
  await page.getByTestId("queued-error").waitFor({ state: "detached" });

  // Nobody can say whether it was read: held, first, and only the person sends it again.
  await open("&queued=2");
  await page.getByTestId("queue-send-now").click();
  await delivery("pending").waitFor();
  await outcome("Lose reply");
  await reason.getByText("Held because Claude Code may have read it already").waitFor();
  assert.equal(await row.first().getAttribute("data-test-held"), "true");
  assert.equal(await row.nth(1).getAttribute("data-test-held"), "false");
  await row.first().getByTestId("queued-error").waitFor();
  assert.deepEqual(await says("queue-send-held"), {
    words: "Send it again",
    tip: "Goes into the running turn. Nothing stops.",
    line: "Sent now, it goes into the running turn. Nothing stops.",
  });
  assert.deepEqual((await asked()).interrupts, 0);
  await looks("send-now-unconfirmed");

  // An agent that takes nothing in its turn is stopped for it, and that is what the button says.
  const stops = {
    words: "Stop and send",
    tip: "Stops the turn and what Grok Build runs in the background, then sends this message",
    line: "Stop and send ends the turn and what Grok Build runs in the background.",
  };
  await open("unsupported&queued=2");
  await reason.getByText("Grok Build is still working").waitFor();
  assert.deepEqual(await says("queue-send-now"), stops);
  assert.equal(await page.getByRole("button", { name: "Send now", exact: true }).count(), 0);
  await looks("stop-and-send");
  await page.getByTestId("queue-send-now").click();
  await reason.getByText("Stopping the current turn").waitFor();
  assert.deepEqual(await asked(), { ...nothing, sendNow: ["waiting-1"], interrupts: 1 });
  assert.equal(await page.getByTestId("queue-does").count(), 0, "the turn is stopping already");

  // Work that goes on after a turn reads as working too, but there is no turn to say anything of.
  await open("unknown-turn&queued=2&held=stop");
  await reason.getByText("Held after you stopped Claude Code").waitFor();
  assert.deepEqual(await says("queue-send-held"), {
    words: "Send it now",
    tip: "Send the held message now; the messages after it follow",
    line: null,
  });

  // What a button does is read before it is pressed: whole, at the smallest window and with the
  // most buttons beside it.
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: 960, height: 640 });
  for (const scenario of ["&queued=2", "unsupported&queued=2", "unsupported&queued=3&held=stop"]) {
    await page.goto(`${url}/?preview=steering&case=${scenario}`);
    const line = page.getByTestId("queue-does");
    await line.waitFor();
    assert.deepEqual(
      await line.evaluate((node) => ({
        cut: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight,
        beside: [...document.querySelectorAll(".chat-queue-head-actions button")].every(
          (button) => button.getBoundingClientRect().left >= node.getBoundingClientRect().right,
        ),
      })),
      { cut: false, beside: true },
      `${scenario}: what the button does is cut or covered`,
    );
  }
  await page.setViewportSize({ width, height });
}

export async function checkSteering(browser, url, out, engine) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    patience(page, 12000);
    const errors = [];
    uncaught(page, errors);
    const input = page.getByTestId("composer-input");
    const steer = page.getByTestId("composer-steer");
    const delivery = (state) => page.locator(`[data-steering-state="${state}"]`);
    const outcome = (name) => page.getByRole("button", { name, exact: true }).click();
    /** What the window asked of the core. */
    const asked = () => page.evaluate(() => window.steeringCalls);
    const nothing = { steer: 0, send: 0, expected: "", sendNow: [], interrupts: 0 };
    const steeredOnce = { ...nothing, steer: 1, expected: "fixture-turn" };
    const looks = async (name) => {
      await settled(page);
      assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, [], name);
      await page.screenshot({ path: resolve(out, `${engine}-steering-${name}.png`) });
    };
    const open = async (scenario = "") => {
      await page.goto(`${url}/?preview=steering&case=${scenario}`);
      await input.waitFor();
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="composer-input"]').disabled,
      );
    };

    for (const scenario of ["unsupported", "idle", "unknown-turn", "recovered"]) {
      await open(scenario);
      assert.equal(await steer.count(), 0, `${scenario} incorrectly offers steering`);
    }
    await delivery("unconfirmed").waitFor();
    await page.getByText("Keep this visible after recovery", { exact: true }).waitFor();

    // An agent that takes nothing in its turn (Grok Build here) says it goes after the turn.
    await open("unsupported");
    await input.fill("Then update the changelog");
    await page.getByTestId("composer-after-turn").waitFor();
    assert.equal(await steer.count(), 0);
    assert.equal(
      await page.getByRole("button", { name: "Queue message", exact: true }).isEnabled(),
      true,
    );
    await looks("after-turn");

    // Claude Code takes one either way, like Codex: Steer sends it into the turn, Enter queues it.
    await open();
    await input.fill("Use the existing index");
    assert.equal(await page.getByTestId("composer-after-turn").count(), 0);
    assert.equal(await steer.textContent(), "Steer");
    assert.match((await steer.getAttribute("title")) ?? "", /running turn\. Nothing stops\./);
    assert.equal(
      await page.getByTestId("composer-send").getAttribute("title"),
      "Queue message (Enter)",
    );
    await steer.click();
    await delivery("pending").waitFor();
    assert.equal(await steer.isDisabled(), true);
    assert.equal(await page.getByTestId("composer-send").isDisabled(), true);
    assert.equal(await page.getByTestId("composer-stop").isEnabled(), true);
    await input.press("Enter");
    assert.deepEqual(await asked(), steeredOnce);
    await outcome("Accept");
    await delivery("accepted").waitFor();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="composer-input"]').value === "",
    );
    assert.equal(await page.getByText("Use the existing index", { exact: true }).count(), 1);
    await looks("accepted");

    for (const [button, state] of [
      ["Reject", "rejected"],
      ["Lose reply", "unconfirmed"],
    ]) {
      await open();
      await input.fill("Keep this draft");
      await steer.click();
      await delivery("pending").waitFor();
      await outcome(button);
      await delivery(state).waitFor();
      await page.getByTestId("composer-error").waitFor();
      assert.equal(await input.inputValue(), "Keep this draft");
      assert.deepEqual(await asked(), steeredOnce);
    }

    await open();
    await input.fill("First instruction");
    await steer.click();
    await delivery("pending").waitFor();
    await input.fill("A newer draft");
    await outcome("Accept");
    await delivery("accepted").waitFor();
    assert.equal(await input.inputValue(), "A newer draft");

    await open();
    await input.fill("A late acknowledgement");
    await steer.click();
    await delivery("pending").waitFor();
    await page.getByTestId("composer-stop").click();
    await page.getByTestId("composer-force-stop").waitFor();
    await delivery("pending").waitFor();
    await outcome("End turn");
    await delivery("unconfirmed").waitFor();
    assert.equal(await steer.count(), 0);
    assert.equal(await input.inputValue(), "A late acknowledgement");
    await outcome("Accept");
    await delivery("accepted").waitFor();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="composer-input"]').value === "",
    );
    assert.deepEqual(await asked(), { ...steeredOnce, interrupts: 1 });

    // The agent has it and is in the middle of a step. The box is free again for the next one.
    await open();
    await input.fill("Skip the slow ones");
    await steer.click();
    await outcome("Take");
    await delivery("waiting").getByText("Claude Code reads this at its next step").waitFor();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="composer-input"]').value === "",
    );
    await looks("waiting");
    // The turn ends first: the agent answers it in a turn of its own, where alone it stands now.
    await outcome("End turn");
    await delivery("waiting").waitFor({ state: "detached" });
    assert.equal(await page.getByText("Skip the slow ones", { exact: true }).count(), 1);
    assert.equal(await page.locator("[data-steering-state]").count(), 0);
    await input.fill("And this one after it");
    assert.equal(await steer.isEnabled(), true, "the new turn takes messages too");

    await queueActions(page, { url, open, outcome, asked, looks, nothing, delivery });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { checkEngines } = await import("./engines.mjs");
  const out = fileURLToPath(new URL("../../../target/steering-browser/", import.meta.url));
  await mkdir(out, { recursive: true });
  for (const [engine, browserType] of checkEngines()) {
    const browser = await browserType.launch();
    try {
      await checkSteering(browser, await previewUrl(), out, engine);
      console.log(
        `${engine}: qualified steering, exact turn, delivery states, draft retention, Stop, Send now and Stop and send passed`,
      );
    } finally {
      await browser.close();
    }
  }
}
