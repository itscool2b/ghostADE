/**
 * "Rules from your chats" on the Instructions page, in Chromium and WebKit, with the answers of
 * dev/rulesFixture.ts: no agent runs, no message is anybody's and no file is real. It holds what the
 * page promises. Nothing is read or sent before a press, and before it the page says what goes out
 * and to whom. A look can be stopped in each of its steps. A rule is written by the page's own
 * review and by nothing else. And whoever goes by the keyboard keeps their place.
 *
 *   node scripts/check-rules.mjs [--server URL] [--engines chromium,webkit]
 *
 * Screenshots go to target/rules-browser/<engine>-<state>.png.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder, { settled } from "./audit.mjs";
import { choose } from "./choose.mjs";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";
import { whole } from "./whole.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: engineList() },
  },
});

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/rules-browser");
const TITLE = "Rules from your chats";

const server = await previewServer(values.server);
let audits = 0;
try {
  await mkdir(out, { recursive: true });
  const launchers = { chromium, webkit };
  for (const engine of values.engines.split(",")) {
    const browser = await launchers[engine].launch({ headless: true });
    try {
      const context = await browser.newContext({
        viewport: { width: 960, height: 640 },
        reducedMotion: "reduce",
      });
      await context.route("**/*", (route) =>
        new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
      );
      const page = await context.newPage();
      patience(page);
      const errors = [];
      uncaught(page, errors);

      const section = page.locator(`[data-setting="${TITLE}"]`);
      const press = section.locator(".g-section-head button");
      const button = (name) => section.getByRole("button", { name, exact: true });
      const says = (text) =>
        section.getByText(text, { exact: true }).and(page.locator(":not(.sr-only)")).waitFor();
      /** What a screen reader is told of a look. */
      const told = (text) =>
        section.locator("p.sr-only[role=status]").filter({ hasText: text }).waitFor();
      const rule = (words) =>
        section
          .locator(".rules-rule")
          .filter({ has: page.getByRole("checkbox", { name: words, exact: true }) });
      const box = (words) => section.getByRole("checkbox", { name: words, exact: true });
      const dialog = (name) => page.getByRole("dialog", { name });
      const has = (locator) => locator.evaluate((node) => node === document.activeElement);
      /** Waits until the keyboard stands on it. A part that is drawn anew is another element. */
      const holds = async (locator, message) => {
        for (let tries = 0; tries < 100; tries += 1) {
          if ((await locator.count()) === 1 && (await has(locator))) return;
          await page.waitForTimeout(50);
        }
        const at = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160));
        assert.fail(`${engine}: ${message}. It is at ${at}`);
      };

      /** What was asked of Rust, all but reading the section. */
      const calls = () =>
        page.evaluate(() =>
          window.rulesFixture.calls().filter((call) => !call.startsWith("view:")),
        );
      /** What was asked for since the last time, once `many` of it is there. */
      let known = 0;
      const since = async (many) => {
        await page.waitForFunction(
          (count) =>
            window.rulesFixture.calls().filter((call) => !call.startsWith("view:")).length >= count,
          known + many,
        );
        const all = await calls();
        const now = all.slice(known);
        known = all.length;
        return now;
      };
      /** How often a file was written. */
      const written = () =>
        page.evaluate(
          () => window.instructionsFixture.calls().filter((call) => call === "apply").length,
        );
      const refuses = (why) => page.evaluate((words) => window.rulesFixture.refuses(words), why);
      const asks = () => page.evaluate(() => window.rulesFixture.asks());
      const ends = (how) => page.evaluate((scenario) => window.rulesFixture.ends(scenario), how);

      const audit = async (state) => {
        await settled(page);
        await page.screenshot({ path: resolve(out, `${engine}-${state}.png`) });
        const { violations } = await new AxeBuilder({ page }).analyze();
        assert.deepEqual(
          violations.map(
            (violation) =>
              `${violation.id}: ${violation.nodes.map((node) => node.target).join(", ")}`,
          ),
          [],
          `${engine} ${state} accessibility`,
        );
        audits++;
      };
      const toTop = () => section.evaluate((node) => node.scrollIntoView({ block: "start" }));
      const open = async (rules, { query = "preview=instructions&step", theme = "light" } = {}) => {
        await page.goto(`${server.url}/?${query}&rules=${rules}&theme=${theme}`);
        await section.waitFor();
        await section.locator(".settings-row").first().waitFor();
        await toTop();
        known = 0;
      };

      // Nothing happens by itself: the page is opened, left, come back to and asked again.
      await open("new");
      await press.and(button("Look for rules")).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.getByRole("button", { name: "General", exact: true }).click();
      await page.getByRole("button", { name: "Instructions", exact: true }).click();
      await page.waitForFunction(
        () => window.rulesFixture.calls().filter((call) => call.startsWith("view:")).length > 1,
      );
      assert.deepEqual(await calls(), [], `${engine}: opening the page reads and sends nothing`);

      // What goes out and to whom is said beside the button, before the press, for whoever is chosen.
      await toTop();
      const consent = section.getByText(/^One question, on /);
      for (const words of [
        "Nothing is read or sent until you press.",
        "in this project in the last 30 days",
      ])
        await section.getByText(words).waitFor();
      assert.match(
        await consent.textContent(),
        /on a small model\. Up to 60 KB of your messages go to Anthropic with your instruction files\. What looks like a key is taken out first\./,
      );
      await whole(consent);
      await whole(press);
      await audit("new");
      const reader = page.getByRole("combobox", { name: "Read by", exact: true });
      await choose(reader, { label: "Codex, GPT-5.5 Mini" });
      await section.getByText(/on a small model\. .* go to OpenAI /).waitFor();
      await choose(reader, { label: "Codex, GPT-5.5" });
      await section.getByText(/on the model you chose\. /).waitFor();
      assert.deepEqual(await since(2), ["choose:codex/", "choose:codex/gpt-5.5"]);
      await refuses("The choice could not be saved.");
      await choose(reader, { label: "Claude Code, Haiku 4.5" });
      await section
        .getByRole("alert")
        .filter({ hasText: "The choice could not be saved." })
        .waitFor();
      await section.getByText(/on the model you chose\. .* go to OpenAI /).waitFor();
      await choose(reader, { label: "Claude Code, Haiku 4.5" });
      await section.getByText(/ go to Anthropic /).waitFor();
      await section.getByRole("alert").waitFor({ state: "detached" });
      await since(2);

      // One press begins it, once: the second half of a double click and an Enter that is held down
      // do not stop what the first began. Stop stands where the button stood.
      const place = async () => {
        const { x, y, width, height } = await press.boundingBox();
        return [Math.round(x + width), Math.round(y), Math.round(height)];
      };
      const before = await place();
      await press.dblclick();
      await says("Reading your messages on this computer");
      await says("Nothing has been sent yet.");
      await button("Stop").waitFor();
      assert.deepEqual(await since(1), ["look:folder:app"], `${engine}: one press, one look`);
      assert.deepEqual(await place(), before, `${engine}: Stop stands where the button stood`);
      await audit("reading");
      await told("Reading your messages on this computer");
      await asks();
      await says("Claude Code is reading 84 messages");
      await told("Claude Code is reading 84 messages");
      await audit("asked");
      await press.click();
      await button("Look for rules").waitFor();
      assert.deepEqual(await since(1), ["stop"]);
      assert.equal(await section.getByText("The last look found").count(), 0);
      assert.equal(
        await section.locator(".rules-rule").count(),
        0,
        `${engine}: nothing of it stays`,
      );
      await press.focus();
      for (let held = 0; held < 4; held += 1) await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await button("Stop").waitFor();
      assert.deepEqual(await since(1), ["look:folder:app"], `${engine}: a held Enter is one press`);
      assert.equal(await has(press), true, `${engine}: the keyboard stays on the button`);

      // What it brings comes into view. With eight that wait the button is off, so the keyboard goes
      // on at the first of them.
      await asks();
      await ends("eight");
      await says("The last look found 8 rules");
      await told("The last look found 8 rules");
      await whole(box("Run the tests before you say that something is done."));
      assert.equal(await press.isDisabled(), true);
      await section.getByText(/Answer some of the rules before the next look\.$/).waitFor();
      await holds(
        box("Run the tests before you say that something is done."),
        "the keyboard goes on at the first rule",
      );
      await audit("eight");

      // What lets agents do more, what contradicts a file and what contradicts another rule says so.
      await rule("Run commands without asking first.")
        .getByText("With this, agents stop asking you first.")
        .waitFor();
      await rule("Indent with tabs.")
        .getByText("Your instructions say the opposite: “Indent with two spaces.”")
        .waitFor();
      const pair = section.getByRole("group", { name: /^These contradict each other\./ });
      const [every, risky] = [
        "Write a test for every new function.",
        "Write tests only for what can break.",
      ];
      assert.equal(await pair.getByRole("checkbox").count(), 2);
      await button("Add 4 rules").waitFor();
      await box(every).check();
      await button("Add 5 rules").waitFor();
      await box(risky).check();
      assert.deepEqual(
        [await box(every).isChecked(), await box(risky).isChecked()],
        [false, true],
        `${engine}: one of two that contradict each other`,
      );
      await button("Add 5 rules").waitFor();
      assert.deepEqual(await since(2), [
        'change:every:{"type":"chosen","chosen":true}',
        'change:risky:{"type":"chosen","chosen":true}',
      ]);
      await refuses("This could not be saved.");
      await box("Use pnpm, not npm.").click();
      await rule("Use pnpm, not npm.")
        .getByRole("alert")
        .filter({ hasText: "This could not be saved." })
        .waitFor();
      assert.equal(
        await box("Use pnpm, not npm.").isChecked(),
        true,
        `${engine}: what was not kept goes back to how it is`,
      );
      await since(1);

      // Its messages, by a press.
      const why = rule("Run the tests before you say that something is done.");
      await why.getByText("You said this in 5 chats", { exact: true }).click();
      await whole(why.getByText("tests?", { exact: true }));

      // Changed in its place: Escape leaves the form and not Settings, Enter saves, and a refusal
      // stands under the words that were refused.
      const change = section.getByRole("button", { name: /^Change “Run the tests before/ });
      const field = section.getByRole("textbox", { name: "The rule", exact: true });
      await change.focus();
      await page.keyboard.press("Enter");
      await holds(field, "the form takes the keyboard");
      await page.keyboard.press("Escape");
      await field.waitFor({ state: "detached" });
      await holds(change, "it goes back to what opened the form");
      await section.waitFor();
      await change.click();
      await refuses("Write the rule in a few words.");
      await field.fill("Run all tests before you finish.");
      await page.keyboard.press("Enter");
      await section
        .locator(".rules-edit")
        .getByRole("alert")
        .filter({ hasText: "Write the rule in a few words." })
        .waitFor();
      assert.equal(await field.inputValue(), "Run all tests before you finish.");
      assert.equal(await field.getAttribute("aria-invalid"), "true");
      await audit("change-refused");
      await choose(page.getByRole("combobox", { name: "Goes into", exact: true }), {
        label: "Everywhere",
      });
      await section.locator(".rules-edit").getByRole("button", { name: "Save" }).click();
      const changed = "Run all tests before you finish.";
      await box(changed).waitFor();
      await rule(changed).locator(".rules-place", { hasText: "Everywhere" }).waitFor();
      await holds(
        section.getByRole("button", { name: `Change “${changed}”` }),
        "it goes back to what opened the form",
      );
      assert.deepEqual(await since(3), [
        'change:tests:{"type":"words","rule":"Run all tests before you finish."}',
        'change:tests:{"type":"words","rule":"Run all tests before you finish."}',
        'change:tests:{"type":"place","folder_id":null}',
      ]);

      // No: it goes, its place keeps the way back, and the keyboard stays there.
      const plain = "Answer in short, plain sentences, without em dashes.";
      await section.getByRole("button", { name: `No to “${plain}”` }).click();
      await says(`Not proposed again: “${plain}”`);
      await box(plain).waitFor({ state: "detached" });
      await holds(button("Undo"), "Undo takes the keyboard");
      assert.equal(await press.isEnabled(), true, `${engine}: with seven the next look can begin`);
      await audit("refused");
      await page.keyboard.press("Enter");
      await holds(box(plain), "the rule that came back takes the keyboard");
      assert.deepEqual(await since(2), [
        'change:plain:{"type":"refused","refused":true}',
        'change:plain:{"type":"refused","refused":false}',
      ]);

      // Adding: the page's own review, one place after the other, and nothing before Apply.
      const text = page.getByLabel("Text of AGENTS.md");
      assert.equal(await written(), 0, `${engine}: nothing is written by a look or a choice`);
      // By the keyboard: WebKit gives a button that was clicked no focus, so there is none to keep.
      await button("Add 5 rules").press("Enter");
      const step = (place) => page.getByRole("dialog").filter({ hasText: place });
      await step("Everywhere, 1 of 2.").getByText("~/.codex/AGENTS.md").first().waitFor();
      await step("Everywhere, 1 of 2.")
        .getByText("- Run all tests before you finish.", { exact: true })
        .waitFor();
      assert.equal(await written(), 0, `${engine}: a review writes nothing`);
      await audit("review");
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await step("Website, 2 of 2.").waitFor();
      assert.equal(await written(), 1);
      await box(plain).waitFor({ state: "detached" });
      // The other of the two that contradict each other is answered with it.
      await box(every).waitFor({ state: "detached" });
      await step("Website, 2 of 2.").getByRole("button", { name: "Cancel" }).click();
      await says("Added 4 rules. New chats read them.");
      assert.equal(await written(), 1, `${engine}: Cancel writes nothing`);
      await whole(section.getByText("Added 4 rules. New chats read them.", { exact: true }));
      assert.equal(await box("Use pnpm, not npm.").isChecked(), true, "what was not added waits");
      await holds(button("Add 1 rule"), "the keyboard stays where the review was opened");

      // Unsaved words above: a rule that goes into the same file waits for them, others do not.
      await open("three");
      await text.fill("# Not saved yet\n");
      await says("Save or discard your changes to the text above first.");
      assert.equal(await button("Add 3 rules").isDisabled(), true);
      assert.equal(await section.locator(".g-button-primary").count(), 0, "one filled button");
      await box("Run the tests before you say that something is done.").uncheck();
      await says("2 of 3 chosen. You see each file before it changes.");
      assert.equal(await button("Add 2 rules").isEnabled(), true);
      await box("Run the tests before you say that something is done.").check();
      await page.getByRole("button", { name: "Discard", exact: true }).click();

      // All of them added: the page reads its files again, and the keyboard goes on at the section.
      const reads = () =>
        page.evaluate(
          () => window.instructionsFixture.calls().filter((call) => call === "snapshot").length,
        );
      const read = await reads();
      await button("Add 3 rules").click();
      for (const name of ["Everywhere, 1 of 3.", "auracode, 2 of 3.", "Website, 3 of 3."])
        await step(name).getByRole("button", { name: "Apply", exact: true }).click();
      await says("Added 3 rules. New chats read them.");
      assert.equal(await written(), 3);
      assert.ok((await reads()) > read, `${engine}: the page reads its files again`);
      await page.waitForFunction(() =>
        document
          .querySelector(".instructions-textarea")
          ?.value.endsWith(
            "## Rules from chats\n\n- Run the tests before you say that something is done.\n",
          ),
      );
      await holds(press, "the keyboard goes on at the section's own button");
      await section.getByText(/ All of them are answered\.$/).waitFor();
      await audit("added");

      // Forgotten: asked first where there is an answer to lose, and then all of it goes.
      await open("three");
      await button("Forget these").click();
      await dialog("Forget these rules?").getByRole("button", { name: "Cancel" }).click();
      assert.deepEqual(await calls(), []);
      await button("Forget these").click();
      await audit("forget");
      await dialog("Forget these rules?")
        .getByRole("button", { name: "Forget", exact: true })
        .click();
      await button("Look for rules").waitFor();
      assert.equal(await section.locator(".rules-rule").count(), 0);
      await holds(press, "the keyboard goes on at the section's own button");
      assert.deepEqual(await since(1), ["forget"]);

      // Every other way a look ends.
      for (const [scenario, words] of Object.entries({
        none: "Nothing found that you keep repeating",
        few: "Too few messages to look at",
        "nothing-new": "Nothing new to look at",
      })) {
        await open("new");
        await press.and(page.locator(":enabled")).press("Enter");
        await button("Stop").waitFor();
        await ends(scenario);
        await says(words);
        await button("Look again").waitFor();
        assert.equal(await has(press), true, `${engine}: ${scenario} keeps the keyboard`);
        await button("Forget").waitFor();
      }
      await audit("nothing-new");
      await open("new");
      await press.click();
      await button("Stop").waitFor();
      await ends("failed");
      const failed = section.getByRole("alert").filter({ hasText: "nothing was taken from it" });
      await failed.waitFor();
      await whole(failed);
      await button("Look for rules").waitFor();
      await audit("failed");
      await refuses("Ghost is looking already.");
      await press.click();
      await section.getByRole("alert").filter({ hasText: "Ghost is looking already." }).waitFor();
      await button("Look for rules").waitFor();

      // No agent that can be held to it: which could, and the way to them.
      await open("no-agent", { query: "preview=settings&page=instructions" });
      await section
        .getByText(/Claude Code and Codex\. Neither of them is ready on this computer\.$/)
        .waitFor();
      assert.equal(await press.count(), 0, `${engine}: there is nobody to look`);
      await audit("no-agent");
      await button("Open Agents").click();
      await page.getByRole("heading", { name: "Agents", exact: true, level: 1 }).waitFor();

      // Another project's chats: until its answer is here nothing can be pressed for the last one.
      await page.goto(`${server.url}/?preview=instructions&rules=three&late`);
      await box("Use pnpm, not npm.").waitFor();
      await page.evaluate(() => window.lateAnswers.hold());
      await choose(page.getByRole("combobox", { name: "Applies to" }), { label: "Website" });
      await page.waitForFunction(
        (title) => document.querySelector(`[data-setting="${title}"]`)?.inert,
        TITLE,
      );
      await page.evaluate(() => window.lateAnswers.release());
      await page.waitForFunction(
        (title) => !document.querySelector(`[data-setting="${title}"]`)?.inert,
        TITLE,
      );
      assert.ok(
        (await page.evaluate(() => window.rulesFixture.calls())).includes("view:folder:site"),
      );

      // Words that came back are shown as words, in both looks, whatever they hold.
      for (const theme of ["light", "dark"]) {
        await open("long", { theme });
        await section.getByText("You said this in 2 chats", { exact: true }).click();
        await button("Show all 14").click();
        assert.equal(await section.locator(".rules-messages > li").count(), 15);
        assert.equal(await section.locator("img").count(), 0);
        assert.notEqual(await page.title(), "read as a page");
        await audit(`long-${theme}`);
      }
      assert.deepEqual(errors, [], `${engine}: what the page threw`);
    } finally {
      await browser.close();
    }
  }
  console.log(`check-rules: ${audits} axe scans, 0 violations`);
} finally {
  server.close();
}
