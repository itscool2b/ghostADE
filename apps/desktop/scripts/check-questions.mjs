/** Pending question browser checks use only the owned in-memory transport. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { CHOICES, REQUESTS } from "../src/dev/requests.ts";
import { patience } from "./patience.mjs";
import { uncaught } from "./uncaught.mjs";

// Sheets fade in and controls settle their colours; audit only once every finite animation ends.
const settled = (page) =>
  page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );

/**
 * What a request shows is what would be done, to its last character: the agent's own words for it
 * stand over its whole input, a long text says how much there is and opens in place, only a
 * beginning says so, and a character nobody would see is written out. Its answers stay in view
 * wherever it is scrolled, and what became of one that failed with them. In the smallest window.
 */
async function requestsWhole(page, url, out, engine, theme) {
  await page.setViewportSize({ width: 960, height: 640 });
  const card = page.locator('.chat-block[data-kind="permission"]');
  const title = card.getByTestId("permission-title");
  const rows = () =>
    card
      .getByTestId("permission-input")
      .locator("> div")
      .evaluateAll((all) =>
        all.map((row) => [
          row.querySelector("dt").textContent,
          (row.querySelector(".chat-asked-text") ?? row.querySelector("dd")).textContent,
        ]),
      );
  const command = (ask) => REQUESTS[ask].raw_input.command;
  const allow = card.getByRole("button", { name: "Allow once", exact: true });
  const open = async (ask, more = "") => {
    await page.goto(`${url}/?preview=permission&ask=${ask}${more}`);
    await card.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const wide = await card.evaluate((node) =>
      [
        node,
        ...node.querySelectorAll(
          ".chat-kv, .chat-kv *, .chat-block-title, .chat-answers, .chat-answers *",
        ),
      ]
        .filter((part) => part.scrollWidth > part.clientWidth && part.clientWidth > 0)
        .map((part) => part.className || part.tagName),
    );
    assert.deepEqual(wide, [], `${ask}: wider than its place`);
  };
  const dock = page.locator(".chat-permission-dock");
  /** The answers are in view and nothing lies over them; behind them nothing shows either. */
  const answers = async (ask) => {
    for (const part of [0, 0.5, 1]) {
      const seen = await dock.evaluate(async (node, share) => {
        const most = node.scrollHeight - node.clientHeight;
        node.scrollTop = most * share;
        for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
        const row = node.querySelector(".chat-answers");
        const inside = node.getBoundingClientRect();
        const { left, right, bottom } = row.getBoundingClientRect();
        const middle = (left + right) / 2;
        return {
          most,
          reached: [...row.querySelectorAll("button")].map((button) => {
            const box = button.getBoundingClientRect();
            const over = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return box.top >= inside.top && box.bottom <= inside.bottom && button.contains(over);
          }),
          // Held, its ground runs to the dock's rim, and between its round corners.
          under: inside.bottom - bottom,
          ground:
            node.scrollTop >= most - 1 ||
            [left + 30, middle, right - 30].every(
              (x) => document.elementFromPoint(x, inside.bottom - 2) === row,
            ),
        };
      }, part);
      const where = `${ask}, scrolled ${part} of ${seen.most}px`;
      assert.ok(seen.most > 0, `${ask}: all of it fits, so nothing is proven`);
      assert.ok(seen.reached.length > 1, `${where}: it has no answers`);
      assert.ok(seen.reached.every(Boolean), `${where}: its answers are out of view`);
      assert.ok(seen.ground, `${where}: something shows under its answers`);
      if (part < 1) assert.ok(seen.under <= 1.01, `${where}: ${seen.under}px under its answers`);
    }
    await dock.evaluate((node) => {
      node.scrollTop = 0;
    });
  };

  // Forty lines behind six plain words of the agent's own.
  await open("script");
  // What is asked for stands under it on one line, however long the message was.
  const scope = page.locator(".chat-request-scope");
  await scope.locator(".chat-request-prompt").evaluate((prompt) => {
    prompt.textContent = "Clear the old snapshots, then run the sidebar tests again. ".repeat(6);
  });
  assert.deepEqual(
    await scope.evaluate((line) => [
      line.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(line).lineHeight),
      line.scrollWidth - line.clientWidth,
    ]),
    [1, 0],
    "the line under a request breaks, or runs out of it",
  );
  assert.equal(await title.textContent(), REQUESTS.script.title);
  assert.deepEqual(await rows(), [["command", command("script")]]);
  const hidden = () =>
    card
      .locator(".chat-asked-text")
      .first()
      .evaluate((text) => text.scrollHeight - text.clientHeight);
  assert.ok((await hidden()) > 100, "a long command is not folded");
  await answers("script");
  const more = card.getByRole("button", { name: "Show all 40 lines", exact: true });
  assert.equal(await more.getAttribute("aria-expanded"), "false");
  // WebKit brings what takes the keyboard into view a moment later. A person's key comes after
  // that; one that opens the text within that moment has it scroll to where the button went.
  await more.evaluate(async (button) => {
    button.focus();
    for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame);
    await new Promise((done) => setTimeout(done));
  });
  await more.press("Enter");
  const less = card.getByRole("button", { name: "Show less", exact: true });
  assert.equal(await less.getAttribute("aria-expanded"), "true");
  assert.equal(await hidden(), 0);
  await answers("script, whole");
  // What the keyboard goes to is brought over the answers, not under them. It lies behind them here:
  // for the browser that is in view already, and only what is far from it is brought there unasked.
  await allow.focus();
  await less.evaluate((button) => {
    const dock = button.closest(".chat-permission-dock");
    dock.scrollTop +=
      button.getBoundingClientRect().bottom - dock.getBoundingClientRect().bottom + 4;
  });
  await less.focus();
  await page.waitForFunction(
    () =>
      document.activeElement.textContent === "Show less" &&
      document.activeElement.getBoundingClientRect().bottom <=
        document.querySelector(".chat-answers").getBoundingClientRect().top,
  );
  // Answers that would fill half of the dock stand after the rest, or nothing of it could be read.
  assert.equal(await dock.getAttribute("data-held"), "");
  await card.locator(".chat-answers").evaluate((row) => {
    for (let more = 0; more < 60; more += 1)
      row.append(Object.assign(document.createElement("i"), { className: "g-button many" }));
    for (const one of row.querySelectorAll(".many")) one.textContent = "One more answer";
  });
  await page.waitForFunction(() => !document.querySelector(".chat-permission-dock[data-held]"));
  await card.locator(".chat-answers").evaluate((row) => {
    for (const one of row.querySelectorAll(".many")) one.remove();
  });
  await page.waitForFunction(() => document.querySelector(".chat-permission-dock[data-held]"));
  await settled(page);
  assert.deepEqual(
    (await new AxeBuilder({ page }).include('.chat-block[data-kind="permission"]').analyze())
      .violations,
    [],
    `${theme} request accessibility`,
  );
  await page.screenshot({ path: resolve(out, `${engine}-${theme}-request.png`) });

  // The command's own backticks stay in it.
  await open("terminal");
  assert.equal(await title.textContent(), `Run ${command("terminal")}`);
  assert.equal(await title.locator("code").textContent(), command("terminal"));
  assert.equal((await rows())[0][1], command("terminal"));

  await open("windows");
  assert.equal(await title.textContent(), "Run this command");
  // Everything it holds, by its agent's names for it; the note says one of them again.
  const { cwd, reason, additionalPermissions } = REQUESTS.windows.raw_input;
  assert.deepEqual(await rows(), [
    ["command", command("windows")],
    ["cwd", cwd],
    ["reason", reason],
    ["additionalPermissions", JSON.stringify(additionalPermissions)],
  ]);
  assert.equal(await card.getByText(REQUESTS.windows.content[0].text, { exact: true }).count(), 0);

  // An answer is read whole, however long the rule is that it names.
  await open("rule");
  const { label } = REQUESTS.rule.options[1];
  const always = card.getByRole("button", { name: label, exact: true });
  const box = await always.boundingBox();
  assert.ok(box.height > 40, "a long answer is not broken over its lines");
  assert.ok((await allow.boundingBox()).height < box.height, "a short answer is as high as a long");

  // One whose rules have no room in it says where they hold, and a note above has all of them.
  await open("rules");
  assert.match(
    await card.locator('[data-test-option-id="always:0"]').textContent(),
    /^Always allow Bash\(.+… in this project$/,
  );
  assert.equal(await card.getByTestId("tool-text").textContent(), REQUESTS.rules.content[0].text);
  // Whether its answers are held goes by their height, which being held must not change: near the
  // limit every scroll would put them away and bring them back.
  await answers("rules");
  const height = () => card.locator(".chat-answers").evaluate((row) => row.offsetHeight);
  const held = await height();
  await dock.evaluate((node) => node.removeAttribute("data-held"));
  assert.equal(await height(), held, "answers that are held are higher than those that are not");

  // An answer that does not get through says so with the answers, and moves none of them.
  await open("script", "&refuse=answer");
  const before = await allow.boundingBox();
  // Pressed as a hand does: a locator's click scrolls to where the answers would stand unheld.
  await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
  const failure = card.getByRole("alert");
  await failure.waitFor();
  assert.equal(await dock.evaluate((node) => node.scrollTop), 0);
  assert.ok(
    await failure.evaluate((line) => {
      const box = line.getBoundingClientRect();
      const dock = line.closest(".chat-permission-dock").getBoundingClientRect();
      const over = document.elementFromPoint(box.x + 8, box.y + box.height / 2);
      return box.top >= dock.top && box.bottom <= dock.bottom && line.contains(over);
    }),
    "an answer that failed says so out of view",
  );
  assert.deepEqual(await allow.boundingBox(), before, "a failure moves the answers");

  // Only the agent's own words for a command give way to the title, not what reads as they do.
  await open("sandbox");
  assert.equal(await title.textContent(), "true");
  assert.deepEqual(await rows(), [
    ["command", command("sandbox")],
    ["dangerouslyDisableSandbox", "true"],
  ]);

  await open("hidden");
  assert.equal(await title.textContent(), "Run cat notes-<U+202E>txt.sh");
  assert.deepEqual(await rows(), [["command", "cat notes-<U+202E>txt.sh"]]);

  await open("cut");
  await card.getByText("Only the beginning is shown here, of 48,213 bytes in all.").waitFor();
  await card.getByRole("button", { name: "Show full details", exact: true }).click();
  await card.getByText("The whole file, as its agent wrote it.").waitFor();

  // The change itself is drawn, so its texts and its path are not said again above it.
  await open("edit");
  await answers("edit");
  assert.equal(await card.getByTestId("permission-input").count(), 0);
  await card
    .locator('.chat-diff-line[data-op="add"]')
    .getByText('<nav aria-label="Projects">')
    .waitFor();

  // Two texts that read the same say how they differ, where no change says it for them.
  await open("ends");
  assert.deepEqual(await rows(), [
    ...Object.entries(REQUESTS.ends.raw_input),
    ["note", "Only line breaks change."],
  ]);

  await open("line");
  await card.getByRole("button", { name: "Show all 2,008 characters", exact: true }).press("Enter");
  assert.equal(await hidden(), 0);
  assert.equal((await rows())[0][1], command("line"));
}

/**
 * Requests and a question that no longer wait, among the steps they were for (`?preview=outcomes`):
 * one line each, which says what became of it and then what it was for, and opens to all that was
 * asked. A step the person refused was declined; nothing failed. The tool an agent asks its
 * questions with is no step beside them. In the smallest window.
 */
async function requestsAnswered(page, url, out, engine, theme) {
  await page.setViewportSize({ width: 960, height: 640 });
  await page.goto(`${url}/?preview=outcomes`);
  await page.getByTestId("worked-for").last().click();
  const transcript = page.getByTestId("transcript");
  const lines = page.locator(".chat-settled");
  await lines.first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  const always = REQUESTS.rule.options[1].label;
  const [which, where] = CHOICES;
  const answers = "You answered: Only the old ones \u00b7 Chromium, WebKit";
  const expected = [
    [answers, `${which.question} ${where.question}`, true, "question"],
    ["You chose: Allow once", "Run this command", true],
    [`You chose: ${always}`, "Test the sidebar in WebKit", true],
    ["You chose: Reject", "Edit src/index.css", true],
    ["Auto-approved: Allow once", `Run ${REQUESTS.terminal.raw_input.command}`, true],
    ["Withdrawn by the agent", "Edit src/components/Sidebar.tsx", true],
    ["You chose: Allow once", "Open fonts.example.com", false],
  ];
  /** The list draws only what is near: each line is brought into view, and read there. */
  const line = async (at) => {
    const one = page.locator(`.chat-settled:has-text("${expected[at][1].slice(0, 20)}")`);
    // Not Playwright's own way there: it waits for a row that stands still, and a list that has just
    // changed its size may let go of that row meanwhile.
    const near = () =>
      one.evaluateAll(async ([node]) => {
        node?.scrollIntoView({ block: "nearest" });
        for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
        return node?.isConnected ?? false;
      });
    for (let down = 0; !(await near()) && down < 24; down += 1)
      await transcript.evaluate(async (node, step) => {
        node.scrollTop = step * 160;
        for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
      }, down % 12);
    return one;
  };
  for (const [at, [words, title, opens, kind = "permission"]] of expected.entries()) {
    const one = await line(at);
    assert.equal(await one.getByTestId(`${kind}-resolution`).textContent(), words);
    assert.equal(await one.getByTestId(`${kind}-title`).first().textContent(), title);
    assert.equal(await one.getByTestId(`${kind}-toggle`).count(), opens ? 1 : 0, words);
    const { height, wide } = await one.evaluate((node) => ({
      height: node.getBoundingClientRect().height,
      wide: node.scrollWidth - node.clientWidth,
    }));
    assert.ok(height <= 28.5, `${words}: ${height}px high for one line`);
    assert.equal(wide, 0, `${words}: wider than its place`);
    // Beside the step it was for, whose name and whose words begin where its own do.
    const starts = await one.evaluate((node) => {
      const left = (part) => part.getBoundingClientRect().left;
      const row = [...document.querySelectorAll(".chat-tool-group-toggle")].at(-1);
      return [
        left(node.querySelector(".chat-settled-icon")) -
          left(row.querySelector(".chat-tool-group-kinds svg")),
        left(node.querySelector(".chat-settled-words")) -
          left(row.querySelector(".chat-tool-label")),
      ];
    });
    assert.ok(
      starts.every((off) => Math.abs(off) < 0.6),
      `${words}: ${starts}px off its step`,
    );
  }

  // The step that was refused, and the one that really failed.
  const result = (title) =>
    page
      .locator(".chat-tool-group")
      .filter({ hasText: title })
      .locator(".chat-tool-group-result")
      .evaluate((end) => [end.textContent, end.dataset.tone, getComputedStyle(end).color]);
  await line(3);
  const [declined, declinedTone, quiet] = await result("src/index.css");
  assert.deepEqual([declined, declinedTone], ["Declined", "declined"]);
  await line(5);
  const [failed, failedTone, red] = await result("src/components/Sidebar.tsx");
  assert.deepEqual([failed, failedTone], ["Failed", "failed"]);
  assert.notEqual(quiet, red, "a declined step is as red as a failed one");
  await page.screenshot({ path: resolve(out, `${engine}-${theme}-answered.png`) });

  // Opened from the keyboard: an answer that was cut with a rule in it is read whole, and all that
  // was asked stands under it, once.
  const rule = await line(2);
  const toggle = rule.getByTestId("permission-toggle");
  const room = () =>
    rule
      .getByTestId("permission-resolution")
      .evaluate((words) => words.scrollWidth - words.clientWidth);
  assert.ok((await room()) > 20, "a long answer is not cut, so nothing is proven");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await rule.locator(".chat-tool-well").waitFor();
  await settled(page);
  assert.equal(await room(), 0, "an answer is still cut once it is open");
  assert.equal(
    await rule.getByTestId("permission-title").evaluate((title) => getComputedStyle(title).opacity),
    "0",
    "what it was for is said twice",
  );
  assert.equal(await rule.locator(".chat-block-title").textContent(), REQUESTS.rule.title);
  assert.deepEqual(
    await rule
      .getByTestId("permission-input")
      .locator("> div")
      .evaluateAll((all) => all.map((row) => row.textContent)),
    [`command${REQUESTS.rule.raw_input.command}`],
  );
  assert.deepEqual(
    (await new AxeBuilder({ page }).include('[data-testid="transcript"]').analyze()).violations,
    [],
    `${theme} answered requests accessibility`,
  );
  await page.screenshot({ path: resolve(out, `${engine}-${theme}-answered-open.png`) });
  await page.keyboard.press("Enter");
  await rule.locator(".chat-tool-well").waitFor({ state: "hidden" });
  assert.ok((await room()) > 20);

  // A question opens to each of its parts and the answer it got. Its line stays one, also where
  // the chat is too narrow for all that was answered.
  await page.setViewportSize({ width: 560, height: 640 });
  const question = await line(0);
  assert.equal(await page.getByText(/ask(ed|ing)? 2 questions/i).count(), 0, "said twice");
  const itself = question.getByTestId("question-toggle");
  const tall = () => itself.evaluate((node) => node.getBoundingClientRect().height);
  const folded = await tall();
  await itself.press("Enter");
  await question.locator(".chat-tool-well").waitFor();
  await settled(page);
  assert.equal(await tall(), folded, "an answered question's line takes more room once it is open");
  assert.ok(
    await question
      .getByTestId("question-resolution")
      .evaluate((words) => words.scrollWidth > words.clientWidth),
    "the pane is wide enough for the whole answer: this proves nothing",
  );
  await page.setViewportSize({ width: 960, height: 640 });
  await settled(page);
  assert.deepEqual(
    await question
      .getByTestId("question-answers")
      .locator("dt, dd")
      .evaluateAll((all) => all.map((part) => part.textContent)),
    [which.question, "Only the old ones", where.question, "Chromium, WebKit"],
  );
  assert.equal(await question.getByRole("button").count(), 0, "an answered question asks again");
  await page.screenshot({ path: resolve(out, `${engine}-${theme}-answered-question.png`) });
}

/** Light and dark each in a tab of its own: Chromium strands a tab's load at about its 45th page. */
export async function checkQuestions(browser, url, out, engine) {
  for (const theme of ["light", "dark"]) await questionsIn(theme, browser, url, out, engine);
}

async function questionsIn(theme, browser, url, out, engine) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
    colorScheme: theme,
  });
  try {
    const page = await context.newPage();
    patience(page, 12000);
    const errors = [];
    uncaught(page, errors);
    const dock = page.getByRole("region", { name: "Waiting for your response" });
    const question = dock.locator('[data-test-request-id="question-1"]');
    const input = page.getByTestId("composer-input");
    const open = async (scenario) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${url}/?preview=questions&case=${scenario}`);
      await input.waitFor();
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="composer-input"]').disabled,
      );
    };
    await open("startup");
    await input.fill("Retain this draft during recovery");
    await page.getByTestId("transcript").evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    await question.waitFor();
    assert.equal(await input.isVisible(), false);
    assert.equal(await page.locator('[data-test-request-id="question-1"]').count(), 1);
    await dock.getByText("Session request", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.questionCalls), []);
    const choice = question.getByRole("button", { name: "Use advertised default", exact: true });
    await choice.focus();
    await page.keyboard.press("Enter");
    assert.equal(await choice.isDisabled(), true);
    assert.equal(
      await question.getByRole("button", { name: "Dismiss", exact: true }).isDisabled(),
      true,
    );
    assert.deepEqual(await page.evaluate(() => window.questionCalls), [
      { id: "question-1", answer: { type: "select", index: 0 } },
    ]);
    await page.getByRole("button", { name: "Background update", exact: true }).click();
    assert.equal(await choice.isDisabled(), true);
    await page.getByRole("button", { name: "Fail answer", exact: true }).click();
    await question.getByRole("alert").waitFor();
    assert.equal(await choice.isEnabled(), true);
    await choice.focus();
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Resolve answer", exact: true }).click();
    await dock.waitFor({ state: "detached" });
    await input.waitFor();
    assert.equal(await input.inputValue(), "Retain this draft during recovery");
    await page.getByRole("button", { name: "Reattach chat", exact: true }).click();
    await input.waitFor();
    assert.equal(await dock.count(), 0);
    assert.equal((await page.evaluate(() => window.questionCalls)).length, 2);
    await page.getByTestId("transcript").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.getByText("Informational update only", { exact: true }).waitFor();
    await settled(page);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);

    await open("turn");
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    await dock.getByText("Turn request", { exact: false }).waitFor();
    const radio = question.getByRole("radio", { name: "Unit tests", exact: true });
    await radio.focus();
    await page.keyboard.press("Space");
    assert.equal(await radio.isChecked(), true);
    await page.getByRole("button", { name: "Background update", exact: true }).click();
    assert.equal(await radio.isChecked(), true);
    await question.getByRole("button", { name: "Submit answers", exact: true }).focus();
    await page.keyboard.press("Enter");
    assert.equal(await radio.isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => window.questionCalls), [
      {
        id: "question-1",
        answer: {
          type: "questions",
          answers: [{ question_id: "scope", selected: [0], text: null }],
        },
      },
    ]);
    await page.getByRole("button", { name: "Resolve answer", exact: true }).click();
    await dock.waitFor({ state: "detached" });

    // Several paragraphs in one question (Oh My Pi's plan, Pi's confirm): the first asks, and the
    // rest is read under it in the lines it was sent in. They ran together as one heading.
    for (const [scenario, where, lines, answers] of [
      ["plan", ".chat-question-legend > span", 6, ["Approve", "Refine plan"]],
      ["confirm", '[data-testid="question-prompt"]', 2, ["Yes", "No"]],
    ]) {
      await open(scenario);
      await page.getByRole("button", { name: "Ask question", exact: true }).click();
      await question.waitFor();
      const drawn = await question.locator(where).evaluate((element) => {
        const rest = element.querySelector(".chat-asked-rest");
        const weight = (part) => Number(getComputedStyle(part).fontWeight);
        return {
          asks: element.firstChild.textContent,
          lines: rest.innerText.split("\n").length,
          under: rest.getBoundingClientRect().top - element.getBoundingClientRect().top > 20,
          lighter: weight(rest) < weight(element),
        };
      });
      assert.equal(drawn.asks.endsWith("?"), true, `${scenario} is asked by ${drawn.asks}`);
      assert.deepEqual([drawn.lines, drawn.under, drawn.lighter], [lines, true, true], scenario);
      for (const name of answers) {
        const role = scenario === "plan" ? "radio" : "button";
        assert.equal(await question.getByRole(role, { name, exact: true }).count(), 1, name);
      }
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-${scenario}-question.png`) });
    }

    await open("mixed");
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    await question.waitFor();
    assert.equal(await page.locator('[data-test-request-id="permission-1"]').count(), 0);
    await dock.getByText("1 more request waiting", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Reattach chat", exact: true }).click();
    await question.waitFor();
    assert.deepEqual(await page.evaluate(() => window.questionCalls), []);
    await radio.check();
    await question.getByRole("button", { name: "Submit answers", exact: true }).click();
    assert.equal(await radio.isDisabled(), true);
    await page.getByRole("button", { name: "Withdraw question", exact: true }).click();
    await question.waitFor({ state: "detached" });
    assert.equal(await input.isVisible(), false, "remaining permission still owns composer");
    await dock.locator('[data-test-request-id="permission-1"]').waitFor();
    const allow = dock.getByRole("button", { name: "Allow once", exact: true });
    await allow.focus();
    await page.keyboard.press("Enter");
    assert.equal(await allow.isDisabled(), true);
    await page.getByRole("button", { name: "Fail answer", exact: true }).click();
    await dock.getByRole("alert").waitFor();
    await allow.click();
    await page
      .getByRole("button", { name: "Resolve answer", exact: true })
      .evaluate((button) => button.click());
    await dock.waitFor({ state: "detached" });
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);
    assert.deepEqual(await page.evaluate(() => window.permissionCalls), [
      { id: "permission-1", optionId: "allow" },
      { id: "permission-1", optionId: "allow" },
    ]);

    await open("permission-first");
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    await allow.waitFor();
    assert.equal(await question.count(), 0, "a question does not jump ahead of a permission");
    await dock.getByRole("button", { name: "Reject", exact: true }).click();
    await page
      .getByRole("button", { name: "Resolve answer", exact: true })
      .evaluate((button) => button.click());
    await question.waitFor();
    assert.equal(await dock.evaluate((element) => element === document.activeElement), true);
    await question.getByRole("button", { name: "Dismiss", exact: true }).click();
    await page
      .getByRole("button", { name: "Resolve answer", exact: true })
      .evaluate((button) => button.click());
    await dock.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.questionCalls), [
      { id: "question-1", answer: null },
    ]);

    await open("group");
    await input.fill("Keep my composer draft");
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    const next = question.getByRole("button", { name: "Next", exact: true });
    const back = question.getByRole("button", { name: "Back", exact: true });
    const freeText = question.getByTestId("question-free-text");
    assert.equal(await question.getByTestId("question-group").count(), 1);
    assert.equal(await next.isDisabled(), true);
    await radio.check();
    await next.focus();
    await page.keyboard.press("Enter");
    assert.equal(await question.getByTestId("question-group").count(), 1);
    assert.equal(
      await page.evaluate(() => document.activeElement.textContent),
      "Which details should I report?",
    );
    await question.getByRole("checkbox", { name: "Failures", exact: true }).check();
    await question.getByRole("checkbox", { name: "Timing", exact: true }).check();
    await freeText.fill("Include skipped checks");
    await page.getByRole("button", { name: "Ask another question", exact: true }).click();
    await dock.getByText("1 more request waiting", { exact: true }).waitFor();
    assert.equal(await page.locator('[data-test-request-id="question-2"]').count(), 0);
    await back.click();
    assert.equal(await radio.isChecked(), true);
    await freeText.fill("Only the changed packages");
    assert.equal(await radio.isChecked(), false);
    await freeText.press("Enter");
    assert.equal(
      await question.getByRole("checkbox", { name: "Timing", exact: true }).isChecked(),
      true,
    );
    assert.equal(await freeText.inputValue(), "Include skipped checks");
    await next.click();
    const submit = question.getByRole("button", { name: "Submit answers", exact: true });
    assert.equal(await submit.isDisabled(), true);
    await freeText.fill("No network calls");
    await settled(page);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
    await page.screenshot({ path: resolve(out, `${engine}-${theme}-question-step.png`) });
    assert.deepEqual(
      await page.evaluate(() => window.questionCalls),
      [],
      "steps do not send partial answers",
    );
    await freeText.press("Enter");
    assert.equal(await back.isDisabled(), true);
    assert.equal(await submit.isDisabled(), true);
    const expected = {
      id: "question-1",
      answer: {
        type: "questions",
        answers: [
          { question_id: "scope", selected: [], text: "Only the changed packages" },
          { question_id: "details", selected: [0, 1], text: "Include skipped checks" },
          { question_id: "notes", selected: [], text: "No network calls" },
        ],
      },
    };
    assert.deepEqual(await page.evaluate(() => window.questionCalls), [expected]);
    await page.getByRole("button", { name: "Fail answer", exact: true }).click();
    await question.getByRole("alert").waitFor();
    assert.equal(await freeText.inputValue(), "No network calls");
    await back.click();
    assert.equal(await freeText.inputValue(), "Include skipped checks");
    await next.click();
    assert.equal(await freeText.inputValue(), "No network calls");
    await submit.click();
    await page
      .getByRole("button", { name: "Resolve answer", exact: true })
      .evaluate((button) => button.click());
    const last = dock.locator('[data-test-request-id="question-2"]');
    await last.waitFor();
    await last.getByRole("textbox", { name: "Your answer", exact: true }).fill("All set");
    await last.getByRole("button", { name: "Submit", exact: true }).click();
    await page
      .getByRole("button", { name: "Resolve answer", exact: true })
      .evaluate((button) => button.click());
    await dock.waitFor({ state: "detached" });
    assert.equal(await input.inputValue(), "Keep my composer draft");
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);
    assert.deepEqual(await page.evaluate(() => window.questionCalls), [
      expected,
      expected,
      { id: "question-2", answer: { type: "input", text: "All set" } },
    ]);

    // An MCP server's form: each mistake at its field, focus on the first, the exact answer.
    await open("form");
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    const form = question.getByTestId("question-form");
    await form.getByText("From the deploy MCP server.", { exact: true }).waitFor();
    const fieldInput = (id) => form.locator(`[data-test-field="${id}"]`).first();
    await form.getByRole("button", { name: "Submit", exact: true }).click();
    await form.getByText("Project name is required.", { exact: true }).waitFor();
    await form.getByText("Choose one for Region.", { exact: true }).waitFor();
    assert.equal(
      await fieldInput("name").evaluate((node) => node === document.activeElement),
      true,
      "focus did not go to the first mistake",
    );
    assert.deepEqual(await page.evaluate(() => window.questionCalls), []);
    await fieldInput("name").fill("aura-web");
    await form.getByRole("radio", { name: "Virginia", exact: true }).check();
    await fieldInput("email").fill("not an email");
    await form.getByRole("button", { name: "Submit", exact: true }).click();
    await form.getByText("Email must be an email address.", { exact: true }).waitFor();
    await fieldInput("email").fill("ops@example.com");
    // A number stays as it was typed. The browser's own field made 15 of "1,5", and a wheel over it
    // changed the number instead of scrolling the chat.
    const replicas = form.getByRole("spinbutton", { name: "Replicas" });
    await replicas.fill("1,5");
    await form.getByRole("button", { name: "Submit", exact: true }).click();
    await form.getByText("Replicas must be a whole number.", { exact: true }).waitFor();
    assert.equal(await replicas.inputValue(), "1,5");
    const stepped = [];
    for (const key of ["ArrowUp", "ArrowUp", "ArrowDown"]) {
      await replicas.press(key);
      stepped.push(await replicas.inputValue());
    }
    assert.deepEqual(stepped, ["2", "3", "2"], "the arrow keys of a number");
    await replicas.hover();
    await page.mouse.wheel(0, 120);
    await settled(page);
    assert.equal(await replicas.inputValue(), "2", "a wheel over a number changed it");
    await form.getByRole("checkbox", { name: "Email me when it is live" }).check();
    await form.getByRole("checkbox", { name: "Tracing", exact: true }).check();
    await settled(page);
    assert.deepEqual(
      (await new AxeBuilder({ page }).include("[data-testid=question-form]").analyze()).violations,
      [],
      `${theme} form accessibility`,
    );
    await page.screenshot({ path: resolve(out, `${engine}-${theme}-mcp-form.png`) });
    await form.getByRole("button", { name: "Submit", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.questionCalls), [
      {
        id: "question-1",
        answer: {
          type: "form",
          accept: true,
          values: [
            { id: "name", value: { type: "text", text: "aura-web" } },
            { id: "region", value: { type: "choices", selected: [1] } },
            { id: "replicas", value: { type: "number", number: 2 } },
            { id: "notify", value: { type: "boolean", value: true } },
            { id: "email", value: { type: "text", text: "ops@example.com" } },
            { id: "features", value: { type: "choices", selected: [0, 2] } },
          ],
        },
      },
    ]);
    await page.getByRole("button", { name: "Resolve answer", exact: true }).click();
    await dock.waitFor({ state: "detached" });
    // In the chat, one line that opens to every field with what it got, and to whose form it was.
    const became = page.locator('.chat-settled[data-test-request-id="question-1"]');
    const words = became.getByTestId("question-resolution");
    await words.waitFor();
    assert.equal(
      await words.textContent(),
      "You answered: aura-web · Virginia · 2 · Yes · ops@example.com · Logs, Tracing",
    );
    await became.getByTestId("question-toggle").click();
    await became.getByText("From the deploy MCP server.").waitFor();
    assert.equal(
      await became.locator(".chat-tool-well .chat-block-title").textContent(),
      await became.getByTestId("question-title").textContent(),
      "a form opens without its own words",
    );
    assert.deepEqual(await became.locator("dt, dd").allTextContents(), [
      ...["Project name", "aura-web", "Region", "Virginia", "Replicas", "2"],
      ...["Email me when it is live", "Yes", "Email", "ops@example.com"],
      ...["Features", "Logs, Tracing"],
    ]);

    // An agent's own form is nobody's server's, and a text of several lines keeps them: in a
    // field of one line they would run into one, and be sent so.
    await open("own-form");
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    await form.waitFor();
    assert.equal(await form.getByTestId("form-source").count(), 0);
    assert.equal(await fieldInput("notes").inputValue(), "Keep it small.\nThanks.");
    assert.deepEqual(
      await form
        .getByTestId("form-input")
        .evaluateAll((inputs) =>
          inputs.map((node) => `${node.dataset.testField}: ${node.localName}`),
        ),
      ["name: input", "workers: input", "places__other: input", "tests: input", "notes: textarea"],
    );
    await fieldInput("name").fill("orbit");
    // Words beside a group of choices choose "Other" for it, and go with it.
    const other = form.getByRole("checkbox", { name: "Other", exact: true });
    await fieldInput("places__other").fill("Attic");
    assert.equal(await other.isChecked(), true);
    await other.uncheck();
    assert.equal(await fieldInput("places__other").inputValue(), "");
    await fieldInput("places__other").fill("Garage");
    assert.equal(await other.isChecked(), true);
    // A mistake in it is one like any other: said at the field, and that is gone to.
    await fieldInput("notes").fill("");
    await form.getByRole("button", { name: "Submit", exact: true }).click();
    assert.deepEqual(await form.locator(".chat-form-error").allTextContents(), [
      "This is required.",
    ]);
    assert.equal(await page.evaluate(() => document.activeElement?.localName), "textarea");
    await fieldInput("notes").fill("Keep it small.\nThanks.");
    assert.equal(await form.locator(".chat-form-error").count(), 0);
    // As tall as its text, with room for a line more.
    assert.equal(await fieldInput("notes").getAttribute("rows"), "3");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("No hurry.");
    // Enter is a new line there, and sends nothing.
    assert.deepEqual(await page.evaluate(() => window.questionCalls), []);
    await settled(page);
    assert.deepEqual(
      (await new AxeBuilder({ page }).include("[data-testid=question-form]").analyze()).violations,
      [],
      `${theme} own form accessibility`,
    );
    await page.screenshot({ path: resolve(out, `${engine}-${theme}-own-form.png`) });
    await form.getByRole("button", { name: "Submit", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.questionCalls), [
      {
        id: "question-1",
        answer: {
          type: "form",
          accept: true,
          values: [
            { id: "name", value: { type: "text", text: "orbit" } },
            { id: "workers", value: { type: "number", number: 2 } },
            { id: "places", value: { type: "choices", selected: [0, 2] } },
            { id: "places__other", value: { type: "text", text: "Garage" } },
            { id: "tests", value: { type: "boolean", value: false } },
            { id: "notes", value: { type: "text", text: "Keep it small.\nThanks.\nNo hurry." } },
          ],
        },
      },
    ]);
    await page.getByRole("button", { name: "Resolve answer", exact: true }).click();
    await dock.waitFor({ state: "detached" });
    await words.waitFor();
    await became.getByTestId("question-toggle").click();
    assert.equal(
      await became.locator("dd").last().innerText(),
      "Keep it small.\nThanks.\nNo hurry.",
    );
    // What was written beside the choices is one answer with them.
    assert.deepEqual((await became.locator("dt, dd").allTextContents()).slice(4, 8), [
      ...["Which places?", "Home, Garage"],
      ...["Write tests too", "No"],
    ]);

    // A step in the browser: where it leads, set apart; Decline refuses.
    await open("link");
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    await question.getByTestId("link-target").getByText("github.com", { exact: true }).waitFor();
    assert.equal(
      await question.getByRole("link", { name: "Open in browser" }).getAttribute("href"),
      "https://github.com/login/device?code=AB12",
    );
    await settled(page);
    assert.deepEqual(
      (await new AxeBuilder({ page }).include('[data-test-request-id="question-1"]').analyze())
        .violations,
      [],
      `${theme} browser step accessibility`,
    );
    await question.getByRole("button", { name: "Decline", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.questionCalls), [
      { id: "question-1", answer: { type: "confirm", yes: false } },
    ]);
    await page.getByRole("button", { name: "Resolve answer", exact: true }).click();
    await dock.waitFor({ state: "detached" });
    // It still says where it would have led.
    await words.waitFor();
    assert.equal(await words.textContent(), "You declined");
    await became.getByTestId("question-toggle").click();
    await became.getByText("https://github.com/login/device?code=AB12").waitFor();

    await open("turn");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Ask question", exact: true }).click();
    await question.waitFor();
    await settled(page);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: resolve(out, `${engine}-${theme}-question-dock.png`) });

    await requestsWhole(page, url, out, engine, theme);
    await requestsAnswered(page, url, out, engine, theme);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { chromium, webkit } = await import("playwright");
  const out = fileURLToPath(new URL("../../../target/questions-browser/", import.meta.url));
  await mkdir(out, { recursive: true });
  for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
    const browser = await launcher.launch();
    try {
      await checkQuestions(browser, process.env.CHECK_URL ?? "http://127.0.0.1:1468", out, engine);
      console.log(
        engine +
          ": question docking, keyboard answers, pending/error/withdraw/reattach, draft retention and whole requests passed",
      );
    } finally {
      await browser.close();
    }
  }
}
