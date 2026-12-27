/**
 * Browser fixture evidence for the larger dictation model (docs/local-dictation.md, "The larger
 * model"): Settings > Voice > Larger model. No native window and no network: the settings fixture
 * stands in for the download and records what was asked of it.
 *
 * The row says what the model is, what it costs and where it comes from before anything is
 * fetched. Download shows what has arrived and can be cancelled; what arrived is kept and Continue
 * goes on from it. Once it is here dictation names it as the model in use, and Remove returns to
 * the built-in one. A failure says why. A copy with nowhere to keep a model offers nothing.
 *
 * The built-in model is the default (owner, 27 November 2026): nothing is fetched unasked, and a
 * model that is here but not chosen (an earlier copy fetched it by itself) leaves the built-in one
 * in use until its switch is turned on; turning it off goes back.
 * Usage: node scripts/check-dictation-larger.mjs [--server URL] [--engines chromium,webkit]
 */
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: { server: { type: "string" }, engines: { type: "string", default: engineList() } },
});
const server = await previewServer(values.server);
const url = server.url;

async function inspect(engine, launcher) {
  const browser = await launcher.launch();
  try {
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        colorScheme: theme,
      });
      const page = await context.newPage();
      patience(page, 12000);
      const errors = [];
      uncaught(page, errors);
      const what = (text) => `${engine} ${theme}: ${text}`;
      const row = page.locator('[data-setting="Larger model"]');
      const control = page.getByTestId("larger-model");
      const dictation = page.locator('[data-setting="Dictation"]');
      const log = () => page.evaluate(() => window.largerFixture.log());

      // Before anything is fetched: what it is, what it costs, where it comes from.
      await page.goto(`${url}/?preview=settings&page=voice`);
      await row.waitFor();
      await dictation
        .getByText("Parakeet TDT-CTC 110M, built in and ready", { exact: false })
        .waitFor();
      const offer = await row.textContent();
      assert.match(offer, /Parakeet Ultra makes about 40% fewer mistakes/, what("what it is"));
      assert.match(offer, /A one-time 486 MB download from Hugging Face/, what("what it costs"));
      assert.deepEqual(await log(), [], what("nothing is fetched until it is asked for"));
      assert.deepEqual(
        (await new AxeBuilder({ page }).include('[data-setting="Larger model"]').analyze())
          .violations,
        [],
        what("the offer"),
      );

      // Download: what has arrived, and a way to stop.
      await control.getByRole("button", { name: "Download" }).click();
      await row.getByText("Downloading Parakeet Ultra: 365 of 486 MB.").waitFor();
      assert.equal(await control.getByRole("button", { name: "Download" }).count(), 0);
      assert.deepEqual(
        (await new AxeBuilder({ page }).include('[data-setting="Larger model"]').analyze())
          .violations,
        [],
        what("while it downloads"),
      );
      // Cancel keeps what arrived, and Continue goes on from it.
      await control.getByRole("button", { name: "Cancel" }).click();
      await row.getByText("What arrived so far is kept.", { exact: false }).waitFor();
      await control.getByRole("button", { name: "Continue" }).click();
      await row.getByText("Downloading Parakeet Ultra: 365 of 486 MB.").waitFor();
      assert.deepEqual(
        await log(),
        ["download from 0", "cancel", "download from 0.75"],
        what("the second download continued from what was kept"),
      );
      // It arrives and is checked: dictation names it, and the row offers to remove it.
      await page.evaluate(() => window.largerFixture.finish());
      await dictation
        .getByText(
          "Parakeet Ultra, downloaded and ready: English and 24 other European languages",
          {
            exact: false,
          },
        )
        .waitFor();
      await row.getByText("Parakeet Ultra is in use.", { exact: false }).waitFor();
      assert.equal(await control.getByRole("button", { name: "Remove" }).count(), 1);
      assert.equal(
        await control.getByRole("switch", { name: "Use Parakeet Ultra" }).isChecked(),
        true,
        what("downloading it chose it"),
      );
      assert.equal(
        await control.getByRole("button", { name: /Download|Continue|Cancel/ }).count(),
        0,
      );
      assert.ok(
        (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0,
        what("no sideways overflow"),
      );
      // Remove: the built-in model again, and the offer.
      await control.getByRole("button", { name: "Remove" }).click();
      await dictation
        .getByText("Parakeet TDT-CTC 110M, built in and ready", { exact: false })
        .waitFor();
      await control.getByRole("button", { name: "Download" }).waitFor();
      assert.equal((await log()).at(-1), "remove");

      // A failure says why, and the download can be asked for again.
      await control.getByRole("button", { name: "Download" }).click();
      await row.getByText("Downloading Parakeet Ultra", { exact: false }).waitFor();
      await page.evaluate(() =>
        window.largerFixture.fail(
          "The download is not the file Ghost expects, so it was discarded.",
        ),
      );
      const alert = page.getByTestId("larger-model-error");
      await alert.waitFor();
      assert.equal(
        await alert.textContent(),
        "The download is not the file Ghost expects, so it was discarded.",
      );
      await dictation
        .getByText("Parakeet TDT-CTC 110M, built in and ready", { exact: false })
        .waitFor();
      await control.getByRole("button", { name: "Download" }).waitFor();

      // Here but not chosen: the built-in model stays in use until the switch is turned on.
      await page.goto(`${url}/?preview=settings&page=voice&larger=downloaded`);
      await row
        .getByText("Parakeet Ultra is downloaded. Dictation uses the built-in model", {
          exact: false,
        })
        .waitFor();
      await dictation
        .getByText("Parakeet TDT-CTC 110M, built in and ready", { exact: false })
        .waitFor();
      const use = control.getByRole("switch", { name: "Use Parakeet Ultra" });
      assert.equal(await use.isChecked(), false, what("downloaded is not chosen"));
      assert.deepEqual(await log(), [], what("the page asks for nothing by being open"));
      assert.deepEqual(
        (await new AxeBuilder({ page }).include('[data-setting="Larger model"]').analyze())
          .violations,
        [],
        what("here but not chosen"),
      );
      await use.click();
      await dictation.getByText("Parakeet Ultra, downloaded and ready", { exact: false }).waitFor();
      await row.getByText("Parakeet Ultra is in use.", { exact: false }).waitFor();
      assert.equal(await use.isChecked(), true);
      await use.click();
      await dictation
        .getByText("Parakeet TDT-CTC 110M, built in and ready", { exact: false })
        .waitFor();
      assert.deepEqual(await log(), ["use larger", "use built-in"]);
      assert.equal(await row.getByText("by itself", { exact: false }).count(), 0);

      // Already here when the page opens.
      await page.goto(`${url}/?preview=settings&page=voice&larger=ready`);
      await row.getByText("Parakeet Ultra is in use.", { exact: false }).waitFor();
      await control.getByRole("button", { name: "Remove" }).waitFor();
      // A copy with nowhere to keep a model offers nothing.
      await page.goto(`${url}/?preview=settings&page=voice&larger=none`);
      await dictation
        .getByText("Parakeet TDT-CTC 110M, built in and ready", { exact: false })
        .waitFor();
      assert.equal(await row.count(), 0, what("no row without somewhere to keep it"));
      // Settings' search finds it.
      await page.goto(`${url}/?preview=settings`);
      await page.getByRole("searchbox", { name: "Search settings" }).fill("parakeet ultra");
      await page
        .getByRole("navigation", { name: "Matching settings" })
        .getByRole("button", { name: "Larger model", exact: false })
        .first()
        .waitFor();

      assert.deepEqual(errors, [], what("no page errors"));
      await context.close();
    }
    console.log(
      `${engine}: the larger dictation model is offered, downloaded, cancelled and continued, chosen, used and removed`,
    );
  } finally {
    await browser.close();
  }
}

try {
  for (const engine of values.engines.split(",")) {
    const launcher = { chromium, webkit }[engine];
    assert.ok(launcher, `Unsupported engine: ${engine}`);
    await inspect(engine, launcher);
  }
} finally {
  server.close();
}
