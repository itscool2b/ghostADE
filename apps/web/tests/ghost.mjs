import assert from "node:assert/strict";
import { bring, PATIENT, redrawn, settled, toTop, until } from "./page.mjs";

export const PARTS = [
  "#top",
  "#subscriptions",
  "#agents",
  "#factory",
  "#remote",
  "#tour",
  "#features",
  "#faq",
  "#changelog",
  "#download",
];
export const HERO = "#top .hero-ghost";

export async function ghostComes(page) {
  const icon = page.locator(`${HERO} .g-ghost-body`);
  await icon.waitFor();
  assert.equal(await icon.evaluate((mark) => getComputedStyle(mark).fill), "rgb(144, 213, 253)");
  const box = await icon.boundingBox();
  assert.ok(box.width > 80 && box.height > 70);
}

export async function ghostsRest(page, html) {
  assert.match(html, /class="hero-ghost"/);
  await ghostComes(page);
  assert.equal(await page.locator(".hero .g-ghost").count(), 1);
  assert.equal(await redrawn(page, `${HERO} path`, 360), false);
}

export async function heroVisits(page) {
  await toTop(page);
  await ghostComes(page);
  await page.mouse.move(40, 250);
  assert.ok(await redrawn(page, `${HERO} path`, PATIENT), "the ghost looks at the pointer");
  const ghost = page.locator(HERO);
  await ghost.focus();
  await ghost.press("Enter");
  await until(
    page,
    () => document.querySelectorAll(".hero-ghost path").length > 1,
    null,
    "a twirl draws a ribbon",
  );
  await ghostComes(page);
}

export async function headingClear(page, heading) {
  await bring(page, heading);
  await settled(page);
  const clear = await page.locator(heading).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const bar = document.querySelector(".site-nav").getBoundingClientRect();
    return (
      box.top >= bar.bottom - 1 && box.left >= 0 && box.right <= innerWidth + 1 && box.height > 1
    );
  });
  assert.ok(clear, `${heading} clears the bar`);
}

export async function questionsRead(page) {
  await bring(page, "#faq");
  const questions = page.locator(".faq-item");
  for (const index of [2, 4, 2, 6]) {
    const item = questions.nth(index);
    await item.locator("summary").click();
    await settled(page);
    assert.equal(await page.locator(".faq-item[open]").count(), 1);
    assert.ok(await item.locator(".faq-answer").isVisible());
  }
  await questions.nth(6).locator("summary").press("Enter");
  assert.equal(await page.locator(".faq-item[open]").count(), 0);
}
