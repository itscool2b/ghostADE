// What the remote page offers round the computer it shows: to stand on the home screen, and to tell
// a person when an agent needs them. And Back, which an installed page has no bars for. The page's
// fixture stands in for the computer, the browser's own answers and its address at a push service
// (app/remote/fixture.ts); remote-app.mjs has the built page with its worker.
import assert from "node:assert/strict";
import { join } from "node:path";
import AxeBuilder, { settled as atRest } from "../../desktop/scripts/audit.mjs";

/**
 * A phone in a hand and one on its side in the light, the smallest one and a tablet in the dark: how a
 * page is laid out does not go by its colours.
 */
const WINDOWS = {
  light: [
    [390, 844],
    [568, 320],
  ],
  dark: [
    [320, 568],
    [820, 1180],
  ],
};

/** A page of the fixture, by a finger, and what is asked of any state of it. */
async function visit(
  { browser, name, base, out },
  appearance = "light",
  [width, height] = WINDOWS.light[0],
) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: true,
    reducedMotion: "reduce",
    colorScheme: appearance,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Nothing of it goes anywhere else. (A route that refused it would turn the browser's cache off, and
  // the development server serves a page in some hundred files.)
  page.on("request", (request) => {
    if (!/^(?:data|blob):/.test(request.url()) && !request.url().startsWith(base))
      errors.push(`asked for ${request.url()}`);
  });
  const at = `${name} ${appearance} ${width}x${height}`;
  const stands = async () => {
    await page.evaluate(() => document.fonts.ready);
    await atRest(page);
  };
  return {
    context,
    page,
    errors,
    at,
    open: async (query) => {
      await page.goto(`${base}remote?fixture&appearance=${appearance}${query}`, {
        timeout: 45_000,
      });
      await page.locator(".remote-screen, .remote-said:not(:has(.script-loading))").waitFor();
    },
    /** Nothing is wider than the window or its place, or too small for a finger. */
    fits: async (what) => {
      await stands();
      const wrong = await page.evaluate(() => {
        const shown = (node) => node.checkVisibility() && !node.closest("[inert]");
        const wide = [...document.querySelectorAll("body, body *")].filter(
          (node) =>
            shown(node) &&
            node.scrollWidth > node.clientWidth + 1 &&
            node.clientWidth > 1 &&
            getComputedStyle(node).overflowX !== "visible" &&
            getComputedStyle(node).textOverflow !== "ellipsis" &&
            // The wordmark's words are drawn; the ones a reader is given are never seen.
            !node.matches("input, select, svg, svg *, .g-wordmark-text *"),
        );
        const offered = ".remote-offer, .remote-menu, .remote-dialog, .remote-paste";
        const small = [...document.querySelectorAll(`:is(${offered}) :is(button, input, select)`)]
          .map((node) => node.closest("label") ?? node)
          .filter((node) => shown(node) && node.getBoundingClientRect().height < 44);
        return {
          page: document.documentElement.scrollWidth > innerWidth,
          wide: wide.map((node) => node.className || node.tagName),
          small: small.map((node) => node.textContent || node.className),
        };
      });
      // Firefox has no touch here, so its presses are a mouse's.
      if (name === "firefox") wrong.small = [];
      assert.deepEqual(wrong, { page: false, wide: [], small: [] }, `${at}: ${what}`);
    },
    reads: async (what, part) => {
      const { violations } = await new AxeBuilder({ page })
        .setLegacyMode()
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .include(part)
        .analyze();
      const found = violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)]);
      assert.deepEqual(found, [], `${at}: ${what}`);
    },
    shot: async (what) => {
      await stands();
      await page.screenshot({
        path: join(out, `${name}-${appearance}-${width}-${what}.png`),
        animations: "disabled",
      });
    },
  };
}

const push = (page) => page.evaluate(() => window.pushFixture.getState());

/** Opens the computer's menu, and the notifications in it. */
async function openMenu(page) {
  await page.getByRole("button", { name: "This computer", exact: true }).click();
  return page.getByRole("button", { name: /^Notifications/ });
}

async function openNotifications(page) {
  await (await openMenu(page)).click();
  const sheet = page.getByRole("dialog", { name: "Notifications" });
  await sheet.waitFor();
  return sheet;
}

/** The menu's notifications: on and off, what of, one to try, refused, and where there are none. */
export async function notifications(given, appearance) {
  for (const window of WINDOWS[appearance]) {
    const { context, page, errors, at, open, fits, reads, shot } = await visit(
      given,
      appearance,
      window,
    );
    try {
      // A computer that offers none, or that a browser cannot take any from: no word about it.
      await open("");
      assert.equal(await (await openMenu(page)).count(), 0, `${at}: nothing is offered`);

      await open("&push=off");
      let sheet = await openNotifications(page);
      const row = page.getByRole("button", { name: /^Notifications/, includeHidden: true });
      assert.equal(await row.textContent(), "NotificationsOff");
      const all = sheet.getByRole("switch", { name: "Notifications from Studio" });
      assert.equal(await sheet.getByRole("switch").count(), 1, `${at}: one switch while it is off`);
      assert.equal(await sheet.getByRole("button").count(), 1, `${at}: and nothing to try`);
      await fits("notifications off");
      await reads("notifications off", ".remote-dialog");
      await shot("notifications-off");
      // Without the computer nothing is turned on, and the sheet says what it waits for.
      await page.evaluate(() => window.remoteFixture.away(true));
      await sheet.getByText("Waiting for Studio.").waitFor();
      assert.equal(await all.isDisabled(), true);
      await page.evaluate(() => window.remoteFixture.away(false));
      await sheet.getByText("Waiting for Studio.").waitFor({ state: "detached" });

      // By the keyboard, as by a finger.
      await all.focus();
      await page.keyboard.press("Space");
      const kinds = ["Needs you", "Finished", "Failed", /^Tasks/];
      for (const kind of kinds)
        assert.equal(await sheet.getByRole("switch", { name: kind }).isChecked(), true);
      assert.equal(await sheet.locator(".g-button-primary").count(), 1, `${at}: one filled button`);
      await fits("notifications on");
      await reads("notifications on", ".remote-dialog");
      await shot("notifications-on");
      await sheet.getByRole("switch", { name: "Finished" }).click();
      await sheet.getByRole("combobox", { name: "Chats" }).selectOption("mine");
      await sheet
        .getByText("Those you started, sent to or answered here, and every task.")
        .waitFor();
      assert.deepEqual((await push(page)).prefs, {
        asking: true,
        finished: false,
        failed: true,
        tasks: true,
        scope: "mine",
      });
      await sheet.getByRole("button", { name: "Send a test notification" }).click();
      await sheet.getByText("Sent. It arrives in a few seconds.").waitFor();
      // The computer goes: what it cannot hear is not pressed.
      await page.evaluate(() => window.remoteFixture.away(true));
      await sheet.getByText("Waiting for Studio.").waitFor();
      const pressed = sheet.locator('input, select, button:not([type="submit"])');
      for (const part of await pressed.all()) assert.equal(await part.isDisabled(), true);
      await page.evaluate(() => window.remoteFixture.away(false));
      await sheet.getByRole("button", { name: "Done" }).click();
      await sheet.waitFor({ state: "detached" });
      assert.equal(await row.textContent(), "NotificationsOn");
      if (given.name !== "webkit")
        assert.ok(await row.evaluate((node) => node === document.activeElement), "focus goes back");

      // An error of the computer or the browser stands in the sheet.
      await row.click();
      await sheet.waitFor();
      await page.evaluate(() =>
        window.pushFixture.change({ error: "This browser could not sign up for notifications." }),
      );
      await sheet.getByRole("alert").waitFor();
      await fits("an error");

      // A no, and where it is undone. A page may not ask again.
      await open("&push=off&answer=no");
      sheet = await openNotifications(page);
      await sheet.getByRole("switch").click();
      await sheet.getByText(/^Your browser blocks this page’s notifications\./).waitFor();
      assert.equal(await sheet.getByRole("switch").isDisabled(), true);
      assert.equal(await row.textContent(), "NotificationsBlocked");
      await fits("blocked");
      await reads("blocked", ".remote-dialog");
      await shot("notifications-blocked");
      await open("&push=blocked&installed");
      sheet = await openNotifications(page);
      await sheet.getByText(/in its settings, under Notifications, Ghost\.$/).waitFor();

      // The browser's own question may be hidden.
      await open("&push=off&answer=never");
      sheet = await openNotifications(page);
      await sheet.getByRole("switch").click();
      await sheet.getByText(/^Your browser is asking you now\./).waitFor();
      await fits("asked");

      // On an iPhone it takes the page as an app.
      await open("&push=home");
      sheet = await openNotifications(page);
      assert.equal(await sheet.getByRole("switch").count(), 0);
      assert.equal(await sheet.getByRole("listitem").count(), 2);
      await fits("the way to the home screen");
      await reads("the way to the home screen", ".remote-dialog");
      await shot("notifications-home");
      assert.deepEqual(errors, []);
    } catch (error) {
      await shot("notifications-unexpected").catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
}

/** The one question after the first message, and what comes of it. */
export async function question(given, appearance) {
  for (const window of WINDOWS[appearance]) {
    const { context, page, errors, at, open, fits, reads, shot } = await visit(
      given,
      appearance,
      window,
    );
    const card = page.locator(".remote-question");
    const write = async () => {
      const field = page.getByRole("textbox", { name: "Message" });
      await field.fill("Now check it in Safari.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.waitForFunction(
        () => document.querySelector(".remote-composer textarea").value === "",
      );
    };
    try {
      await open("&view=chat-idle&push=off&sends");
      assert.equal(await card.count(), 0, `${at}: nobody is asked before they wrote`);
      await write();
      await page.getByRole("region", { name: "Know when an agent needs you?" }).waitFor();
      // Over the message box, and what was read is still there above it.
      const [asked, box, read] = await Promise.all(
        [".remote-question", ".remote-composer-box", ".remote-transcript"].map((part) =>
          page.locator(part).evaluate((node) => {
            const { top, bottom, height } = node.getBoundingClientRect();
            return { top, bottom, height };
          }),
        ),
      );
      assert.ok(asked.bottom <= box.top + 1 && read.bottom <= asked.top + 1, `${at}: in its place`);
      assert.ok(box.bottom <= window[1] && read.height > 40, `${at}: ${read.height}px to read`);
      assert.equal(await card.locator(".g-button-primary").count(), 0, "it is an offer");
      await fits("the question");
      await reads("the question", ".remote-question");
      await shot("question");
      // While something is typed on a phone's keyboard there is no room for both.
      const keyboard = (up) =>
        page.evaluate(
          (up) => document.documentElement.toggleAttribute("data-remote-keyboard", up),
          up,
        );
      await keyboard(true);
      assert.equal(await card.isVisible(), false);
      await keyboard(false);
      await card.getByRole("button", { name: "Not now" }).click();
      await card.waitFor({ state: "detached" });

      // A yes, and what of.
      await open("&view=chat-idle&push=off&sends");
      await write();
      await card.getByRole("button", { name: "Turn on notifications" }).click();
      await card.getByText("Notifications are on.").waitFor();
      await fits("turned on");
      await card.getByRole("button", { name: "Choose" }).click();
      const sheet = page.getByRole("dialog", { name: "Notifications" });
      await sheet.getByRole("switch", { name: "Needs you" }).click();
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      assert.equal((await push(page)).prefs.asking, false);
      await card.getByRole("button", { name: "Done" }).click();
      await card.waitFor({ state: "detached" });

      // A no of the browser's, and no answer yet.
      await open("&view=chat-idle&push=off&sends&answer=no");
      await write();
      await card.getByRole("button", { name: "Turn on notifications" }).click();
      await card.getByText("Notifications stay off.").waitFor();
      assert.equal(await card.getByRole("button").count(), 1);
      await fits("refused");
      await shot("question-refused");
      await open("&view=chat-idle&push=off&sends&answer=never");
      await write();
      await card.getByRole("button", { name: "Turn on notifications" }).click();
      await card.getByText(/^Your browser is asking you now\./).waitFor();
      assert.equal(await card.getByRole("button", { name: "Turning on" }).isDisabled(), true);
      assert.equal(await card.getByRole("button", { name: "Not now" }).isEnabled(), true);

      // Where nothing is offered, or it is on already, nothing asks.
      for (const how of ["", "&push=on", "&push=blocked", "&push=home"]) {
        await open(`&view=chat-idle&sends${how}`);
        await write();
        assert.equal(await card.count(), 0, `${at}: asked with ${how || "nothing offered"}`);
      }
      assert.deepEqual(errors, []);
    } catch (error) {
      await shot("question-unexpected").catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
}

/** The offer to put the page on the home screen, and the page once it stands there. */
export async function installed(given, appearance) {
  for (const window of WINDOWS[appearance]) {
    const { context, page, errors, at, open, fits, reads, shot } = await visit(
      given,
      appearance,
      window,
    );
    const offer = page.locator(".remote-app-offer");
    try {
      await open("");
      assert.equal(await offer.count(), 0, `${at}: a browser that knows no way is offered none`);
      for (const [query, name, words] of [
        ["&offer=prompt", "Put Ghost on your home screen", "Add to home screen"],
        ["&offer=steps", "Put Ghost on your home screen", null],
        ["&offer=prompt&computer", "Have Ghost as an app of its own", "Install"],
      ]) {
        await open(query);
        await page.getByRole("region", { name }).waitFor();
        await fits(name);
        await reads(name, ".remote-app-offer");
        await shot(`offer${query.replaceAll(/\W/g, "-")}`);
        assert.equal(await offer.locator(".g-button-primary").count(), 0, "a quiet one");
        if (words) await offer.getByRole("button", { name: words }).click();
        else {
          assert.equal(await offer.getByRole("listitem").count(), 2);
          await offer.getByRole("button", { name: "Close this offer" }).click();
        }
        await offer.waitFor({ state: "detached" });
        // Taken or closed it does not come back, also not with another screen in between.
        await page.getByRole("button", { name: /Tighten the hero spacing/ }).click();
        await page.getByRole("button", { name: "All chats" }).click();
        await page.getByRole("button", { name: "New chat" }).waitFor();
        assert.equal(await offer.count(), 0);
      }

      // As an app nothing leads out of it by accident: there is no way back in a browser's bar.
      const ways = () => page.locator("main a[href]").count();
      await open("&installed&offer=prompt");
      assert.deepEqual([await offer.count(), await ways()], [0, 0]);
      await page.getByRole("button", { name: "This computer", exact: true }).click();
      await page.getByRole("button", { name: "Pair another computer" }).click();
      const sheet = page.getByRole("dialog", { name: "Pair another computer" });
      const field = sheet.getByRole("textbox", { name: "Pairing link" });
      const go = sheet.getByRole("button", { name: "Go on" });
      assert.equal(await go.isDisabled(), true);
      await fits("another computer");
      await reads("another computer", ".remote-dialog");
      await field.fill("https://example.test/");
      await field.press("Enter");
      await sheet.getByText(/^That is not a whole pairing link\./).waitFor();
      assert.equal(await field.getAttribute("aria-invalid"), "true");
      await fits("half a link");
      // A link of another site would ask this site's relay for a computer it does not know.
      const link = [16, 8, 32]
        .map((bytes) => Buffer.alloc(bytes, 7).toString("base64url"))
        .join(".");
      await field.fill(`https://example.test/remote#${link}`);
      await go.click();
      await sheet.getByText(/^That link is for example\.test/).waitFor();
      await fits("a link of another site");
      await field.fill(` ${new URL(page.url()).origin}/remote#${link}\n`);
      await go.click();
      const question = page.getByRole("heading", { name: "Pair this browser?" });
      await question.waitFor();
      await page.getByRole("button", { name: "Not now" }).click();
      await question.waitFor({ state: "detached" });

      await open("&view=unpaired&installed");
      const unpaired = page.getByRole("heading", { name: "Reach your computer from here." });
      await unpaired.waitFor();
      assert.equal(await ways(), 0, `${at}: nothing to download on a phone`);
      await fits("nothing paired yet");
      await reads("nothing paired yet", ".remote-centered");
      await shot("installed-unpaired");
      // A link's part after the # alone is enough.
      await page.getByRole("textbox", { name: "Pairing link" }).fill(link);
      await page.getByRole("button", { name: "Go on" }).click();
      await question.waitFor();
      await page.goBack();
      await unpaired.waitFor();

      // In an iPhone's browser a link is also the way to the app beside it.
      await open("&view=pair&offer=steps");
      await page.getByRole("button", { name: "Copy link" }).waitFor();
      await fits("a link in Safari");
      await reads("a link in Safari", ".remote-centered");
      await shot("copy-for-app");
      await open("&view=pair");
      assert.equal(await page.getByRole("button", { name: "Copy link" }).count(), 0);
      assert.deepEqual(errors, []);
    } catch (error) {
      await shot("installed-unexpected").catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
}

/** No network: the page says so and goes on trying, and what was read stays. */
export async function unreachable(given, appearance) {
  const { context, page, errors, open, fits, reads, shot } = await visit(given, appearance);
  const words = page.getByText(/^Your computer is not reachable from here\./);
  try {
    await open("&view=offline");
    await words.waitFor();
    await page.locator('.remote-link[data-tone="away"]', { hasText: "Not reachable" }).waitFor();
    assert.equal(await page.locator(".remote-skeleton").count(), 0, "nothing is on its way");
    await fits("no network");
    await reads("no network", ".remote-list-screen");
    await shot("not-reachable");
    await open("");
    const chat = page.getByRole("button", { name: /Tighten the hero spacing/ });
    await page.evaluate(() => window.remoteFixture.gone(true));
    await words.waitFor();
    assert.equal(await chat.isVisible(), true);
    assert.equal(await page.getByRole("button", { name: "New chat" }).isDisabled(), true);
    await page.evaluate(() => window.remoteFixture.gone(false));
    await words.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("button", { name: "New chat" }).isEnabled(), true);
    assert.deepEqual(errors, []);
  } catch (error) {
    await shot("not-reachable-unexpected").catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

/**
 * Back closes what was opened last: the sheet, the menu, the chat. One that was closed on the page
 * leaves nothing behind, so the next Back is not a step that does nothing. No address says what was
 * read.
 */
export async function back(given) {
  const { context, page, errors, open } = await visit(given);
  try {
    await page.goto(`${given.base}favicon.svg`);
    await open("&push=on&installed");
    const start = page.getByRole("button", { name: "New chat" });
    const all = page.getByRole("button", { name: "All chats" });
    const chat = page.getByRole("button", { name: /Tighten the hero spacing/ });
    const heading = page.getByRole("heading", { name: "Tighten the hero spacing" });
    const address = page.url();

    await chat.click();
    await heading.waitFor();
    assert.equal(page.url(), address, "the address does not say which chat");
    await page.goBack();
    await start.waitFor();
    // Forward, to where nothing is open any more, opens nothing and is no trap.
    await page.goForward();
    assert.equal(await heading.count(), 0);
    await chat.click();
    await heading.waitFor();

    // A sheet over the chat goes first.
    const picker = page.getByRole("dialog", { name: "Model and agent" });
    await page.getByRole("button", { name: "Model and agent" }).click();
    await picker.waitFor();
    await page.goBack();
    await picker.waitFor({ state: "detached" });
    assert.equal(await heading.isVisible(), true);
    await all.click();
    await start.waitFor();

    // The menu, and a sheet out of it.
    const sheet = await openNotifications(page);
    await page.goBack();
    await sheet.waitFor({ state: "detached" });
    const menu = page.locator(".remote-menu");
    assert.equal(await menu.isVisible(), true);
    await page.goBack();
    await menu.waitFor({ state: "detached" });
    assert.equal(await start.isVisible(), true);

    // Opened and closed on the page a few times: the next Back leaves the page.
    for (let turn = 0; turn < 3; turn += 1) {
      await chat.click();
      await heading.waitFor();
      await all.click();
      await start.waitFor();
    }
    await page.getByRole("button", { name: "This computer", exact: true }).click();
    await page.getByRole("button", { name: "This computer", exact: true }).click();
    await page.waitForFunction(() => !history.state?.layers);
    await page.goBack();
    await page.waitForURL("**/favicon.svg");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
