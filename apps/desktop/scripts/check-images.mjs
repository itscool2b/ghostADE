/** Image flows on the production components through the owned browser fixture. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { chromium, webkit } from "playwright";
import { painted } from "./painted.mjs";
import { patience } from "./patience.mjs";
import { uncaught } from "./uncaught.mjs";

const out = fileURLToPath(new URL("../../../target/images-browser/", import.meta.url));
await mkdir(out, { recursive: true });

/**
 * A chat that is opened for the first time, with answers as late as the app's (`late`): its words
 * are drawn with the place of the picture over them, in the picture's own shape, and the picture
 * comes into that place. The words used to be drawn first; the picture's place came over them, for a
 * frame on top of the rows below it, and grew once more with the picture. Its dialog opens with the
 * picture in it. Asked of every frame as it is painted. The picture takes its time (`picture`), so
 * that a slow computer's first frame still comes before it.
 */
async function picturesHaveTheirPlace(browser, what) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  patience(page, 12000);
  const recorded = () => {
    window.__words = [];
    window.__dialog = [];
    const at = (node) => {
      const { top, height } = node.getBoundingClientRect();
      return [top, height].map(Math.round);
    };
    return () => {
      const shown = ".chat-transcript-shell:not([data-waits])";
      const words = document.querySelector(`${shown} .chat-user-row > .chat-user`);
      const below = document.querySelector(`${shown} .chat-virtual-row:has(.answer)`);
      const tile = document.querySelector(".chat-user-row .chat-image-open");
      if (words)
        window.__words.push({
          words: at(words),
          tile: tile && at(tile),
          below: at(below),
          here: tile?.querySelector("img") != null,
        });
      const dialog = document.querySelector("dialog[open]:not([data-waits])");
      if (dialog)
        window.__dialog.push([dialog.offsetHeight, dialog.querySelector("img") !== null].join());
    };
  };
  await page.addInitScript({ content: painted(recorded) });
  await page.goto(
    `${process.env.CHECK_URL ?? "http://127.0.0.1:1471"}/?preview=images&one&late&picture=900`,
  );
  await page.waitForFunction(() => window.__words.filter(({ here }) => here).length > 20);
  const seen = await page.evaluate(() => window.__words);
  const [{ here, ...first }] = seen;
  assert.equal(here, false, what("the picture comes later than the words"));
  assert.ok(first.tile, what("the first frame of the words has the picture's place"));
  assert.ok(
    first.words[0] + first.words[1] <= first.below[0],
    what(`the rows below have made room for it: ${JSON.stringify(first)}`),
  );
  for (const { here: _, ...frame } of seen)
    assert.deepEqual(frame, first, what("nothing moves as the picture comes"));
  await page.locator(".chat-user-row .chat-image-open").click();
  await page.waitForFunction(() => window.__dialog.length > 20);
  const dialog = [...new Set(await page.evaluate(() => window.__dialog))];
  assert.equal(dialog.length, 1, what(`the dialog is drawn once, not as ${dialog.join(" and ")}`));
  assert.match(dialog[0], /true$/, what("the dialog opens with its picture"));
  await page.close();
}

for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
  const browser = await launcher.launch();
  try {
    await picturesHaveTheirPlace(browser, (text) => `${engine}: ${text}`);
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      patience(page, 12000);
      const errors = [];
      const remote = [];
      uncaught(page, errors);
      page.on("request", (request) => {
        if (request.url().includes("example.invalid")) remote.push(request.url());
      });
      await page.goto(`${process.env.CHECK_URL ?? "http://127.0.0.1:1471"}/?preview=images`);
      const input = page.getByTestId("composer-input");
      await page
        .getByRole("button", { name: "View Draft screen.png", exact: true })
        .locator("img")
        .waitFor();
      await page
        .getByRole("button", { name: "View screen.png", exact: true })
        .locator("img")
        .waitFor();
      await page
        .getByRole("button", { name: "View Revised screen", exact: true })
        .locator("img")
        .waitFor();
      await page
        .getByRole("button", { name: "View Image unavailable Missing output", exact: true })
        .getByText("Image unavailable")
        .waitFor();
      assert.equal(await input.inputValue(), "Keep the controls compact");
      assert.equal(
        await page.getByTestId("prompt-text").innerText(),
        "Review the attached screen.",
      );
      // The file stands at the top of the chat. The line that repeats the prompt goes as the prompt
      // itself comes into view, and the log settles into its room: a press right after the jump
      // came down on the file and up beside it, since WebKit hears of a scroll a frame late.
      const brief = page.getByRole("button", { name: "View Brief.pdf", exact: true });
      await brief.scrollIntoViewIfNeeded();
      await page.getByTestId("sticky-prompt").waitFor({ state: "detached" });
      await brief.click();
      const file = page.getByRole("dialog", { name: "Brief.pdf" });
      await file.getByText("Make the controls easy to reach on a narrow screen.").waitFor();
      const apart = await file.locator(".chat-file-body").evaluate((text) => {
        const said = text.previousElementSibling.getBoundingClientRect();
        return Math.round(text.getBoundingClientRect().top - said.bottom);
      });
      assert.ok(apart >= 8, `what is said about a file is ${apart}px over its text`);
      await page.keyboard.press("Escape");
      await page.getByTestId("worked-for").click();
      await page.getByTestId("tool-group").click();
      await page
        .getByRole("button", { name: "View controls.png", exact: true })
        .locator("img")
        .waitFor();
      assert.equal(await page.getByText("![Agent image]", { exact: false }).isVisible(), false);
      await page.getByTestId("worked-for").click();
      await page
        .getByRole("button", { name: "View Generated image", exact: true })
        .locator("img")
        .waitFor();
      assert.ok(
        await page.evaluate(() => window.imageCalls.some((call) => call.source.type === "stored")),
      );
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-draft.png`) });
      const draft = page.getByRole("button", { name: "View Draft screen.png", exact: true });
      await draft.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Draft screen.png" });
      await dialog.locator("img").waitFor();
      assert.ok(await dialog.locator("img").evaluate((image) => image.naturalWidth > 0));
      await dialog.getByRole("button", { name: /%, view at actual size$/ }).click();
      await dialog.getByRole("button", { name: "Zoom in", exact: true }).click();
      assert.equal(
        await dialog.getByRole("button", { name: "150%, view at actual size" }).innerText(),
        "150%",
      );
      await dialog.getByRole("button", { name: "Fit to window", exact: true }).click();
      await page.waitForFunction(() =>
        document
          .getAnimations()
          .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
      );
      assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-enlarged.png`) });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(
        (node) => document.activeElement === node,
        await draft.elementHandle(),
      );
      assert.equal(await draft.evaluate((node) => node === document.activeElement), true);
      await page.getByRole("button", { name: "Remove Draft screen.png", exact: true }).click();
      assert.equal(await draft.count(), 0);
      assert.equal(await input.inputValue(), "Keep the controls compact");
      const attachFiles = (type, names) =>
        input.evaluate(
          (node, { type, names }) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            const transfer = new DataTransfer();
            for (const name of names)
              transfer.items.add(new File(["hello"], name, { type: "text/plain" }));
            Object.defineProperty(event, type === "paste" ? "clipboardData" : "dataTransfer", {
              value: transfer,
            });
            node.dispatchEvent(event);
          },
          { type, names },
        );
      await attachFiles("paste", ["notes.txt", "report.docx"]);
      await page.getByRole("button", { name: "Remove notes.txt" }).click();
      await page.getByRole("button", { name: "Remove report.docx" }).click();
      await page.getByRole("button", { name: "Fail image reads" }).click();
      await attachFiles("drop", ["brief.txt", "other.txt"]);
      await page.getByRole("button", { name: "Dismiss other.txt" }).click();
      await page.getByRole("button", { name: "Recover image reads" }).click();
      await attachFiles("paste", ["later.txt"]);
      await page.getByRole("button", { name: "Remove later.txt" }).click();
      await page.getByRole("button", { name: "Retry brief.txt" }).click();
      await page.getByRole("button", { name: "Remove brief.txt" }).click();
      await page.locator('summary[aria-label="Add to message"]').click();
      await page.getByRole("button", { name: "Files and images", exact: true }).click();
      await draft.locator("img").waitFor();
      await page.getByRole("button", { name: "Reattach chat", exact: true }).click();
      await draft.locator("img").waitFor();
      assert.equal(await input.inputValue(), "Keep the controls compact");
      await page.getByRole("button", { name: "Fail image reads", exact: true }).click();
      await draft.click();
      await dialog.getByText("Image unavailable").waitFor();
      // Recovery is external to the dialog; close it, restore the fixture and reopen.
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Recover image reads", exact: true }).click();
      await draft.click();
      await dialog.locator("img").waitFor();
      await page.keyboard.press("Escape");
      await input.fill("Send the screen");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.sentImages.length === 1);
      assert.deepEqual(await page.evaluate(() => window.sentImages[0]), {
        text: "Send the screen",
        attachments: ["draft-image"],
        mentions: [],
      });
      await page.waitForFunction(() => !document.querySelector(".composer-context .chat-image"));
      await page.getByRole("button", { name: "Reattach chat", exact: true }).click();
      await page
        .getByRole("button", { name: "View Draft screen.png", exact: true })
        .last()
        .locator("img")
        .waitFor();
      assert.equal(await page.getByTestId("prompt-text").last().innerText(), "Send the screen");
      for (const width of [1280, 960, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForFunction(async () => {
          const positions = () =>
            Array.from(document.querySelectorAll(".chat-image-open"), (tile) => {
              const { x, y, width, height } = tile.getBoundingClientRect();
              return [x, y, width, height].join(",");
            }).join(" ");
          const before = positions();
          await new Promise(requestAnimationFrame);
          const next = positions();
          await new Promise(requestAnimationFrame);
          return before && before === next && next === positions();
        });
        await page.waitForFunction(() =>
          document
            .getAnimations()
            .every(
              (a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity,
            ),
        );
        assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        await page.screenshot({ path: resolve(out, `${engine}-${theme}-${width}.png`) });
      }
      await page.setViewportSize({ width: 960, height: 800 });
      await page.goto(`${process.env.CHECK_URL ?? "http://127.0.0.1:1471"}/?preview=new-plain`);
      await page.getByRole("button", { name: "Files and images", exact: true }).click();
      await page
        .getByRole("button", { name: "View Screen.png", exact: true })
        .locator("img")
        .waitFor();
      await page.getByRole("button", { name: "View Brief.docx", exact: true }).click();
      await page
        .getByRole("dialog", { name: "Brief.docx" })
        .getByText("Review the new screen.")
        .waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Remove Brief.docx", exact: true }).click();
      assert.equal(await page.getByTestId("new-chat-message").inputValue(), "");
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-new-chat.png`) });
      await page.getByTestId("new-chat-create").click();
      await page.waitForFunction(() =>
        window.newChatFixture?.calls().includes("attach:local-chat:Screen.png"),
      );
      assert.equal(
        await page.evaluate(
          () => window.newChatFixture.calls().filter((value) => value.startsWith("attach:")).length,
        ),
        1,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(remote, []);
      await context.close();
    }
    console.log(
      `${engine}: image drafts, persisted history, local agent images, missing paths, keyboard dialogs, retry, send and light/dark accessibility passed`,
    );
  } finally {
    await browser.close();
  }
}
