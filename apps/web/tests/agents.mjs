// The manual agent chooser keeps its selection and shows one matching continuation of the plan.
import assert from "node:assert/strict";
import { bring, REST, settled, until } from "./page.mjs";

export const AGENTS = [
  "claude-code",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "pi",
  "oh-my-pi",
  "hermes",
];
const radio = (page, id) => page.locator(`#pick-${id}`);
export const nameOf = (page, id) => page.locator(`#name-${id}`);
export const chosen = (page) => page.locator(".agent-choice input:checked").getAttribute("value");

/** A selection changes the reply, never the grid or its labels. */
const names = (page) =>
  page.locator(".agent-choice").evaluateAll((rows) =>
    rows.map((row) => {
      const { left, top, width, right, height } = row.getBoundingClientRect();
      return {
        id: row.querySelector("input").value,
        bounds: [left, top + scrollY, width, height].map(Math.round),
        fits: left >= 0 && right <= innerWidth + 0.5 && row.scrollWidth <= row.clientWidth + 1,
      };
    }),
  );

export async function roster(page, wanted) {
  const group = page.getByRole("radiogroup", { name: "Agents Ghost runs" });
  assert.equal(await group.getByRole("radio").count(), AGENTS.length);
  if (wanted)
    await until(
      page,
      (id) => document.querySelector(".agent-choice :checked")?.value === id,
      wanted,
      `selected ${wanted}`,
    );
  const id = wanted ?? (await chosen(page));
  const rows = await names(page);
  assert.deepEqual(
    rows.map((row) => row.id),
    AGENTS,
  );
  assert.ok(
    rows.every((row) => row.fits && row.bounds[3] >= 44),
    "each name fits a touch target",
  );
  const visible = group.locator(".agent-preview:visible");
  assert.equal(await visible.count(), 1, "one preview");
  assert.equal(await visible.getAttribute("id"), `agent-${id}`);
  assert.equal(await visible.locator(".handoff-plan li[data-active]").count(), 1);
  assert.equal(await radio(page, id).getAttribute("aria-describedby"), `agent-${id}`);
  const source = await nameOf(page, id === "codex" ? "claude-code" : "codex").textContent();
  const recipient = await nameOf(page, id).textContent();
  const chat = visible.locator(".handoff-chat:visible");
  assert.equal(await chat.getAttribute("data-brand"), id);
  const context = await chat.locator(".handoff-context:visible").textContent();
  assert.equal(context.trim().replace(/\s+/g, " "), `${source} ${recipient}`);
  const author = await chat.locator(".handoff-answer strong:visible").textContent();
  assert.equal(author.trim(), recipient);
  const description = await visible.locator("figcaption").textContent();
  assert.ok(description.startsWith(`${recipient} picks up ${source}’s command menu plan.`), id);
}

/** On phones the plan folds away. On larger screens it must remain readable behind the chat. */
async function readable(page, id) {
  const clipped = await page.locator(`#agent-${id}`).evaluate((figure) => {
    const chat = figure.querySelector(".handoff-chat").getBoundingClientRect();
    const plan = figure.querySelector(".handoff-plan").getBoundingClientRect();
    const problems = [];
    if (figure.clientWidth > 545 && !plan.width) problems.push("missing source plan");
    const text = document.createTreeWalker(figure, NodeFilter.SHOW_TEXT);
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      const parent = node.parentElement;
      // The input is decorative and the caption is for screen readers.
      if (!node.textContent.trim() || parent.closest("figcaption, .handoff-compose")) continue;
      const behind = parent.closest(".handoff-plan");
      if (behind && !plan.width) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = [...range.getClientRects()];
      const left = behind ? plan.left : chat.left;
      const right = behind ? chat.left : chat.right;
      if (
        !lines.length ||
        parseFloat(getComputedStyle(parent).fontSize) < 12 ||
        lines.some(
          (line) => line.left < left - 1 || line.right > right + 1 || line.bottom > chat.bottom + 1,
        )
      )
        problems.push(node.textContent);
    }
    return problems;
  });
  assert.deepEqual(clipped, [], `readable handoff to ${id}`);
}

export async function agentsShown(page) {
  await bring(page, ".agents-grid");
  const before = await names(page);
  for (const id of AGENTS) {
    await nameOf(page, id).click();
    await roster(page, id);
    await readable(page, id);
    assert.deepEqual(await names(page), before, `the names stand still after choosing ${id}`);
  }
  await nameOf(page, "claude-code").click();
}

/** Even with motion enabled neither a timer, a scroll nor an incidental hover chooses an agent. */
export async function agentsTurn(page) {
  await bring(page, ".agents-grid");
  await nameOf(page, "opencode").click();
  await nameOf(page, "codex").hover();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(4000);
  await roster(page, "opencode");
  await radio(page, "opencode").press("ArrowRight");
  await roster(page, "antigravity");
  await page.waitForTimeout(REST);
  await settled(page);
  await roster(page, "antigravity");
}

export async function agentsTapped(page) {
  await bring(page, ".agents-grid");
  for (const id of ["hermes", "claude-code", "codex", "cursor"]) {
    await nameOf(page, id).tap();
    await roster(page, id);
    await readable(page, id);
  }
}

export async function agentsChosen(page) {
  await bring(page, "#agents");
  await roster(page, "claude-code");
  await nameOf(page, "codex").click();
  await roster(page, "codex");
  await radio(page, "codex").press("ArrowLeft");
  await roster(page, "claude-code");
  await nameOf(page, "hermes").click();
  await roster(page, "hermes");
  await nameOf(page, "pi").hover();
  await page.waitForTimeout(REST);
  await roster(page, "hermes");
  await page.mouse.move(0, 0);
}
