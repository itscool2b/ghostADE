// The pages beside the home page, alive: the ghost on each of them and what it does there. Checked
// in a page that browser.mjs has opened, with motion.
import assert from "node:assert/strict";
import { changes, eventually, PATIENT, REST, reached, redrawn, settled, until } from "./page.mjs";

const visit = async (page, address) => {
  await page.goto(address);
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-ready"));
};

/** Each route points at the same tour. Escape returns a keyboard user to the opener. */
async function productNavigation(page) {
  const bar = page.getByRole("navigation", { name: "Main" });
  const menus = bar.locator(".nav-group");
  assert.deepEqual(await menus.locator("summary").allTextContents(), ["Product", "Resources"]);
  for (const [i, routes] of [
    ["/#subscriptions", "/#agents", "/#factory", "/#remote", "/#trust", "/#faq"],
    ["/#features", "/#sign-ins", "/#download", "/#before-you-install", "/#installers"],
  ].entries()) {
    const menu = menus.nth(i);
    const summary = menu.locator("summary");
    await summary.press("Enter");
    assert.equal(await bar.locator("details[open]").count(), 1);
    const topics = menu.locator(".nav-products > div:first-child a");
    assert.deepEqual(
      await topics.evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
      routes,
    );
    await reached(topics.last());
    await page.keyboard.press("Escape");
    assert.equal(await bar.locator("details[open]").count(), 0);
    assert.ok(await summary.evaluate((node) => document.activeElement === node));
  }
  for (const path of ["/#features", "/#changelog"]) {
    assert.equal(await bar.locator(`:scope > a[href="${path}"]`).count(), 1);
    assert.equal(await page.locator(`.footer-links a[href="${path}"]:visible`).count(), 1);
  }
}

/** Each file has one measured size and its own checksum, exposed with the keyboard. */
async function installerDetails(page) {
  for (const group of await page.locator(".installer-group").all()) {
    const summary = group.locator(".installer-more summary");
    const files = group.locator(".installer a");
    const addresses = await files.evaluateAll((links) =>
      links.map((link) => ({
        file: new URL(link.href).pathname.split("/").at(-1),
        facts: document.getElementById(link.getAttribute("aria-describedby"))?.textContent,
      })),
    );
    assert.ok(addresses.length);
    for (const { facts } of addresses) assert.match(facts, /\d+\.\d MiB$/);
    const top = () => summary.evaluate((node) => node.getBoundingClientRect().top + scrollY);
    const at = await top();
    await summary.press("Enter");
    const details = group.locator(".installer-more .disclosure-content");
    await eventually(
      page,
      () => details.evaluate((box) => box.clientHeight > 0 && box.clientHeight >= box.scrollHeight),
      "all of the requirements are visible",
    );
    assert.ok(Math.abs((await top()) - at) < 1, "the requirements stay under the hand");
    assert.deepEqual(
      await group.locator("dt:visible").allTextContents(),
      addresses.map(({ file }) => file),
    );
    const hashes = await group.locator("dd code:visible").allTextContents();
    assert.equal(hashes.length, addresses.length);
    for (const hash of hashes) assert.match(hash, /^[0-9a-f]{64}$/i);
    await summary.press("Enter");
    await details.waitFor({ state: "hidden" });
    assert.equal(await group.locator("details[open]").count(), 0);
  }
}

/** The page's one ghost has come to this place among those it goes to, and stands at no other. */
const sits = (page, box, place, what) =>
  until(
    page,
    ([box, place]) => {
      const home = document.querySelector(box);
      const perch = home?.querySelector(`${place} [data-perch]`)?.getBoundingClientRect();
      if (!perch || !home.hasAttribute("data-thread")) return false;
      const { left, right, top, bottom, width } = home
        .querySelector(".thread-ghost")
        .getBoundingClientRect();
      return (
        Math.abs(left + right - perch.left - perch.right) < 6 &&
        Math.abs(top + bottom - perch.top - perch.bottom) < 6 &&
        Math.abs(width - perch.width) < 4 &&
        [...home.querySelectorAll("[data-perch] .g-ghost")].every(
          (printed) => getComputedStyle(printed).visibility === "hidden",
        )
      );
    },
    [box, place],
    what,
  );

/**
 * The download page: the ghost sits on the window of the visitor's own system, goes to the one a
 * hand or the keyboard is on and back, and is glad when an installer is taken.
 */
export async function downloadLives(page, base) {
  await visit(page, `${base}/download`);
  await productNavigation(page);
  // Until the page runs it holds one for each system, and shows the visitor's.
  const button = page.locator(".page-act .btn-primary:visible");
  let system;
  await eventually(
    page,
    async () => {
      system = /^Download for (\w+)$/.exec((await button.textContent()).trim())?.[1];
      return system;
    },
    "the one filled button is for the visitor's own system",
  );
  const groups = await page
    .locator(".installer-group")
    .evaluateAll((all) => all.map(({ id }) => id));
  const own = system.toLowerCase();
  assert.ok(groups.includes(own), own);
  const on = (id, what) =>
    sits(page, ".installers", `#${id}[data-on]`, `the ghost is on ${id} ${what}`);
  await on(own, "from the start");
  const others = groups.filter((id) => id !== own);
  for (const id of others) {
    await page.locator(`#${id} h2`).hover();
    await on(id, "under a hand");
  }
  await page.mouse.move(2, 400);
  await on(own, "again");
  await page.locator(`#${others[0]} .installer a`).first().focus();
  await on(others[0], "with the keyboard");
  // It throws off stars while it twirls.
  await button.evaluate((link) => {
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });
    link.click();
  });
  await page.locator(".installers .g-ghost-stars").waitFor({ state: "attached" });
  await installerDetails(page);
  // A link to a system brings it there.
  await visit(page, `${base}/changelog`);
  await visit(page, `${base}/download#${others[1]}`);
  await on(others[1], "by a link");

  // Both entry points resolve the same six files, including a deep link into a folded directory.
  const files = () =>
    page
      .locator(".installers .installer a")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  const legacy = await files();
  await visit(page, `${base}/#${others[1]}`);
  await page.locator(`.close-files[open] #${others[1]}`).waitFor();
  assert.deepEqual(
    await files(),
    legacy,
    "the inline installer directory matches the download page",
  );
  assert.ok(
    legacy.includes(await page.locator(".close-actions .btn-primary:visible").getAttribute("href")),
    "the suggested installer is one of the published files",
  );
  assert.equal(await page.locator(".close-files #release-notes:visible").count(), 1);
}

/**
 * What a long page is made of stands beside it, and the ghost is at the part being read: at the
 * first, at the last once the page is at its end, and at the one a link was followed to.
 */
export async function railFollows(page, base) {
  for (const [path, label, heading] of [
    ["features", "Feature groups", "#sections .part-head h2"],
    ["changelog", "Months", ".release-month h2"],
    ["privacy", "Contents", ".legal-body h2"],
    ["terms", "Contents", ".legal-body h2"],
  ]) {
    await visit(page, `${base}/${path}`);
    const links = page.locator(`.rail nav[aria-label="${label}"] a`);
    await links.first().waitFor();
    const targets = await page
      .locator(heading)
      .evaluateAll((all) => all.map((node) => `#${node.id}`));
    const hrefs = (all) => all.map((link) => link.pathname === location.pathname && link.hash);
    assert.deepEqual(await links.evaluateAll(hrefs), targets, `${path}: a link to every part`);
    if (path === "features" || path === "changelog") {
      assert.deepEqual(await page.locator(".index-menu a").evaluateAll(hrefs), targets);
      assert.equal(await page.locator(`.nav-bar > .nav-links > a[href="/#${path}"]`).count(), 1);
    }
    if (path !== "features") {
      assert.deepEqual(
        await links.allTextContents(),
        await page.locator(heading).allTextContents(),
      );
    }
    const reads = async (index, what) => {
      await eventually(
        page,
        async () => (await links.nth(index).getAttribute("aria-current")) === "location",
        `/${path} is read ${what}`,
      );
      assert.equal(await page.locator(".rail [aria-current]").count(), 1, "one part at a time");
      await sits(page, ".rail nav", "[aria-current]", `the ghost on /${path} ${what}`);
    };
    await reads(0, "from its beginning");
    const last = (await links.count()) - 1;
    await page.evaluate(() =>
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }),
    );
    await reads(last, "to its end");
    await links.nth(1).click();
    await reads(1, "from the part that was chosen");
    assert.equal(
      new URL(page.url()).hash,
      `#${await page.locator(heading).nth(1).getAttribute("id")}`,
    );
  }
}

/**
 * The zero of the big 404 is the ghost, which leaves the number for a place beside it, is back, and
 * is off at once from under a hand.
 */
export async function zeroStrays(page, base) {
  await page.goto(`${base}/no-such-page`);
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-ready"));
  const slot = page.locator(".error-slot");
  const at = () => slot.getAttribute("data-at");
  const seen = () => slot.locator(".g-ghost-whole:not([hidden])").count();
  assert.equal(await at(), "zero");
  await eventually(page, async () => (await at()) !== "zero", "it leaves the number by itself");
  await eventually(page, async () => (await seen()) === 1, "and turns up elsewhere");
  await eventually(page, async () => (await at()) === "zero", "it comes back", 2 * PATIENT);
  await eventually(page, async () => (await seen()) === 1, "and is the zero again");
  // Once it has landed: on its way in it has eyes for nothing.
  await page.mouse.move(2, 400);
  await page.waitForTimeout(2 * REST);
  await page.locator(".error-slot .error-ghost").hover();
  await eventually(page, async () => (await at()) !== "zero", "it is off from under a hand", 2000);
}

/** Every place that a plan has comes with its ghost, and the others stay empty. */
export async function placesTaken(page, base) {
  await visit(page, `${base}/plus`);
  await until(
    page,
    () => document.querySelector(".tiers").getAnimations({ subtree: true }).length === 0,
    null,
    "every ghost has come to its place",
  );
  await settled(page);
  const drawn = await page.evaluate(() => {
    const ghost = document.createElement("i");
    ghost.style.color = "var(--s-ghost)";
    document.querySelector(".tiers").append(ghost);
    const blue = getComputedStyle(ghost).color;
    ghost.remove();
    return [...document.querySelectorAll(".tier")].map((tier) => [
      tier.dataset.plan,
      [...tier.querySelectorAll(".place use")].filter(
        (one) => getComputedStyle(one).color === blue,
      ).length,
      Math.round(tier.getBoundingClientRect().height),
    ]);
  });
  const [[free, two, one], [plus, all, other]] = drawn;
  assert.deepEqual([free, two, plus, all], ["free", 2, "plus", 25], "a ghost for each connection");
  assert.equal(one, other, "the two cards are one height");
}

/** The page after a payment: a ghost that twirls once, and lives. */
export async function thanksGlad(page, base) {
  await visit(page, `${base}/plus/done`);
  await page.locator("main .g-ghost-stars").waitFor({ state: "attached" });
  assert.ok(await redrawn(page, "main .g-ghost path", PATIENT), "a living ghost says thank you");
  await page.locator("main .g-ghost-stars").waitFor({ state: "detached" });
}

/** A link to a part the home page no longer has goes where that part went, and Back goes past it. */
export async function linksMoved(page, base) {
  for (const [from, to] of [
    ["shipped", "/changelog"],
    ["themes", "/#colorways"],
    ["rooftop", "/#games"],
  ]) {
    await visit(page, `${base}/privacy`);
    await page.goto(`${base}/#${from}`, { waitUntil: "commit" });
    await page.waitForURL(`${base}${to}`);
    const part = new URL(page.url()).hash;
    if (part)
      await until(
        page,
        (part) => {
          const top = document.querySelector(part).getBoundingClientRect().top;
          const bar = document.querySelector(".site-nav").getBoundingClientRect().bottom;
          return top >= bar - 1 && top < window.innerHeight / 2;
        },
        part,
        `#${from} arrives at ${part}`,
      );
    await page.goBack();
    await page.waitForURL(`${base}/privacy`);
  }
}

/** Not one of them goes on in a tab nobody looks at. */
export const pageStirs = (page, within) =>
  changes(page, "main, main *", ["d", "transform", "data-at", "hidden", "class"], within);
