// The manual agent chooser must keep its selection and show one matching undistorted window.
import assert from "node:assert/strict";
import { bring, decoded, REST, settled, until } from "./page.mjs";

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

/** A selection changes the content of the right column, never the grid or its labels. */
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
  assert.equal(await radio(page, id).getAttribute("aria-describedby"), `agent-${id}`);
  assert.match(await visible.locator("figcaption").textContent(), /^Use .+\. .+\.$/);
}

export async function agentsShown(page) {
  await bring(page, ".agents-grid");
  const before = await names(page);
  for (const id of AGENTS) {
    await nameOf(page, id).click();
    await roster(page, id);
    const picture = page.locator(`#agent-${id} img`);
    await decoded(picture);
    assert.deepEqual(
      await picture.evaluate((img) => {
        const { width, height } = img.getBoundingClientRect();
        const file = Number(/-(\d+)\.webp$/.exec(img.currentSrc)?.[1]);
        return {
          matching: img.currentSrc.includes(`/agents/${img.closest("figure").id.slice(6)}-`),
          sharp: file >= width * devicePixelRatio - 1,
          whole: Math.abs(width / height - (window.innerWidth < 600 ? 4 / 5 : 3 / 2)) < 0.01,
          told: img.alt.length > 30,
        };
      }),
      { matching: true, sharp: true, whole: true, told: true },
      id,
    );
  }
  assert.deepEqual(await names(page), before, "the names stand still");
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
