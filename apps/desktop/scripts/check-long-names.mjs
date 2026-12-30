/**
 * Browser fixture evidence that a long name stays in its place, at the smallest window. People, agents
 * and files give names without one space in them: a project, a branch, a tag, a tool's input, a server.
 * Such a name goes on below or ends in dots, whole or with its end marked, and what stands beside it
 * stays where it was: a dialog's title once pushed its own close button out of the window.
 * Usage: node scripts/check-long-names.mjs [--server URL] [--engines chromium,webkit]
 */
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: { server: { type: "string" }, engines: { type: "string", default: engineList() } },
});
const url = values.server ?? (await previewUrl());
const NAME = "enterprise_billing_and_invoice_reconciliation_".repeat(4);

const toolCalls = async (page) => {
  await page.getByTestId("tool-group").filter({ hasText: "browsed 2 pages" }).click();
  await page.evaluate(() => {
    for (const head of document.querySelectorAll(".chat-tool-head"))
      if (!head.parentElement.open) head.click();
  });
};
/** Where: a page, how to come to it, and in each box its names. "dots" ends in them, "whole" goes on below. */
const PLACES = [
  ["/?preview=chat-dialogs", null, [["dialog[open]", ".g-dialog-title", "whole"]]],
  [
    "/?preview=git",
    null,
    [
      [".git-repository", ".git-branch strong", "whole"],
      ["dialog[open]", ".git-section > p", "whole"],
    ],
  ],
  [
    "/?preview=factory",
    null,
    [
      [".overlay-head", ".factory-summary", "whole"],
      [".factory-card", ".factory-card-meta > .g-chip > span", "dots"],
      [".factory-card", ".factory-card-worker", "whole"],
      [".factory-card", ".factory-card-link", "whole"],
    ],
  ],
  [
    "/?preview=factory",
    (page) => page.getByRole("tab", { name: /^Context/ }).click(),
    [[".factory-files", ".factory-file-text > small", "whole"]],
  ],
  [
    "/?preview=tool-details",
    toolCalls,
    [
      // A command's own names are for a screen reader alone.
      [".chat-tool-input", ".chat-tool-input > :not([data-prompt], [data-caption]) > dt", "whole"],
      [".chat-tool-links", ".chat-tool-links a", "dots"],
      [".chat-tool-links", ".chat-tool-links span", "dots"],
    ],
  ],
  [
    "/?preview=diff",
    (page) => page.getByRole("button", { name: "Changes", exact: true }).click(),
    [[".chat-diff-header", ".chat-diff-path strong", "dots"]],
  ],
  [
    "/?preview=accounts",
    null,
    [
      [".chat-block", "[data-testid=usage-limit-account]", "whole"],
      [".chat-block", ".chat-limit-live", "whole"],
    ],
  ],
  [
    "/scripts/fixtures/folder-resolution.html?case=normal",
    (page) => page.getByRole("button", { name: "Search for repository", exact: true }).click(),
    [[".folder-resolver", ".folder-resolver-lead strong", "whole"]],
  ],
  [
    "/?preview=composer-variables",
    async (page) => {
      await page.getByLabel("Add to message").first().click();
      await page.getByTestId("composer-variable").click();
    },
    [["dialog[open]", ".project-variable-lead", "whole"]],
  ],
  [
    "/?preview=agents",
    null,
    [[".agent-pane-head", ".agent-pane-title p > span:last-child", "whole"]],
  ],
  // Another computer has the name its person gave it: in the sidebar, over its page, and where its
  // page cannot be.
  [
    "/?preview=computers&open=studio&computers=studio:removed,attic:ready:2",
    null,
    [
      [".chat-sidebar", ".computer-row > .chat-row-title", "dots"],
      [".computer-header", ".chat-header-title", "dots"],
      [".computer-page", ".ui-pane-message > h2", "whole"],
    ],
  ],
  [
    "/?preview=settings&page=remote&remote=on&setting=Computers",
    null,
    [[".remote-item", ".remote-item .g-card-name > span", "whole"]],
  ],
  [
    "/?preview=instructions&rules=eight",
    (page) => page.getByText("You said this in 5 chats", { exact: true }).click(),
    [
      [".rules-rule", ".rules-rule > .settings-check > span", "whole"],
      [".rules-rule", ".rules-warns > .g-state", "whole"],
      [".rules-why", ".rules-place", "dots"],
      [".rules-rule", ".rules-messages p", "whole"],
      [".rules-rule", ".rules-messages span", "whole"],
    ],
  ],
  [
    "/scripts/fixtures/diagnostics.html?view=error",
    null,
    [[".error-well", ".data-path code", "whole"]],
  ],
];

/** Writes the name into each of its places in turn, and says where it left the box it stands in. */
const strays = ([box, place, how, name]) => {
  const said = [];
  const all = [...document.querySelectorAll(place)].filter((el) => el.getClientRects().length > 0);
  if (all.length === 0) return [`${place}: not on the page`];
  for (const el of all) {
    const words = [...el.childNodes]
      .filter((node) => node.nodeType === 3 && node.data.trim())
      .at(-1);
    const old = words ? words.data : null;
    if (words) words.data = name;
    else continue;
    const range = document.createRange();
    range.selectNodeContents(words);
    const end = Math.max(...[...range.getClientRects()].map((part) => part.right));
    const frame = el.closest(box);
    const edge = frame.getBoundingClientRect().right;
    let kept = end <= edge + 0.5 ? "whole" : "over the edge";
    for (let part = el; part !== frame.parentElement; part = part.parentElement) {
      const { overflowX, textOverflow } = getComputedStyle(part);
      if (overflowX === "visible" || end <= part.getBoundingClientRect().right + 0.5) continue;
      kept = part === el && textOverflow === "ellipsis" ? "dots" : "cut";
      break;
    }
    if (kept !== how) said.push(`${place}: ${kept}, not ${how}`);
    for (const control of frame.querySelectorAll("button, a, summary")) {
      const { right, width } = control.getBoundingClientRect();
      if (width > 0 && right > edge + 0.5)
        said.push(
          `${place}: ${control.ariaLabel ?? control.textContent.slice(0, 40)} is out of its box`,
        );
    }
    if (document.documentElement.scrollWidth > innerWidth) said.push(`${place}: widens the window`);
    words.data = old;
  }
  return [...new Set(said)];
};

async function inspect(engine, launcher) {
  const browser = await launcher.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 960, height: 640 },
      reducedMotion: "reduce",
    });
    const errors = [];
    const said = [];
    const look = async ([path, there, names]) => {
      const page = await context.newPage();
      patience(page, 12000);
      uncaught(page, errors);
      await page.goto(`${url}${path}`);
      await there?.(page);
      for (const [box, place, how] of names) {
        await page.locator(place).first().waitFor();
        said.push(...(await page.evaluate(strays, [box, place, how, NAME])));
      }
      await page.close();
    };
    // Three at a time: all of them at once, in both engines, took a slow Mac over a minute to open.
    const left = [...PLACES];
    const lane = async () => {
      for (let next = left.shift(); next; next = left.shift()) await look(next);
    };
    await Promise.all([lane(), lane(), lane()]);
    assert.deepEqual(said, [], `${engine}: a long name leaves its place`);
    assert.deepEqual(errors, [], `${engine}: no page error`);
    console.log(
      `${engine}: a long name goes on below or ends in dots, and nothing beside it moves away`,
    );
  } finally {
    await browser.close();
  }
}

const launchers = { chromium, webkit };
await Promise.all(
  values.engines.split(",").map((engine) => {
    if (!launchers[engine]) throw new Error(`Unknown engine: ${engine}`);
    return inspect(engine, launchers[engine]);
  }),
);
