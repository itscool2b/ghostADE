/**
 * The browser beside the chat (`?preview=browser`, docs/superpowers/plans/2026-11-09-browser.md):
 * its page placed over the panel and hidden under anything that opens over it, tabs and the start
 * page, Annotate's note (its picture, marks, Send and Add to chat) and its keys, which never reach
 * an agent at work, the notices for downloads, other programs' links and blocked pop-ups, history,
 * and Browser use under Universal plugins (`?preview=customize`), in both appearances, with axe.
 * The native page is a frame here, running the script Ghost puts in every page; the native checks
 * are recorded in the plan.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { aside } from "./aside.mjs";
import AxeBuilder from "./audit.mjs";
import { escapeByItself, patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

async function axe(page, label, scope = "aside[aria-label=Browser]") {
  const result = await new AxeBuilder({ page }).include(scope).analyze();
  assert.deepEqual(
    result.violations.map(
      (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(" ")}`,
    ),
    [],
    `${label}: axe`,
  );
}

/** Whether a page stands over the panel, loaded: its frame is there before anything is in it. */
const frameShown = (page) =>
  page.evaluate(() => {
    const frames = [...document.querySelectorAll("iframe[data-fixture-page]")];
    return frames.some((frame) => frame.style.display === "block" && !!frame.contentWindow?.ipc);
  });

async function until(fn, label, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > deadline) throw new Error(`${label}: timed out`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

/** The script running on a chat's own Run page, without a real server or device. */
export async function checkBotPage(browser) {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 660 },
    deviceScaleFactor: 2,
  });
  const href = "http://localhost:28999/page";
  try {
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `
      <style>body{height:3000px}</style>
      <input id=search aria-label=Search>
      <button onclick="this.textContent='Done'">Start</button>
      <a href="https://elsewhere.test/">Leave</a>
      <form action="https://elsewhere.test/"><input id=out></form>
    `,
      }),
    );
    await page.goto(href);
    await page.addScriptTag({
      path: fileURLToPath(new URL("../src-tauri/src/browser/page.js", import.meta.url)),
    });
    const act = (action, args = {}) =>
      page.evaluate((request) => window.__auraBrowser.linked(request), {
        action,
        href,
        side: 1600,
        ...args,
      });
    const click = (selector) =>
      page
        .locator(selector)
        .evaluate((element) => {
          const box = element.getBoundingClientRect();
          const scale = Math.min(devicePixelRatio, 1600 / Math.max(innerWidth, innerHeight));
          return {
            x: Math.round((box.left + box.width / 2) * scale),
            y: Math.round((box.top + box.height / 2) * scale),
          };
        })
        .then((point) => act("click", point));
    assert.equal(await act("check"), true);
    assert.equal(await click("#search"), true);
    assert.equal(await act("type", { value: "first" }), true);
    assert.equal(await page.locator("#search").inputValue(), "first");
    assert.equal(await act("type", { value: "changed", href: `${href}/different` }), false);
    assert.equal(await page.locator("#search").inputValue(), "first");
    await page.evaluate(() =>
      document.addEventListener("keydown", (event) => {
        window.heard = event.key;
      }),
    );
    assert.equal(await act("press", { value: "Escape" }), true);
    assert.equal(await page.evaluate(() => window.heard), "Escape");
    assert.equal(await click("button"), true);
    assert.equal(await page.locator("button").textContent(), "Done");
    assert.equal(await click("a"), false);
    assert.equal(await click("#out"), false);
    assert.equal(await act("scroll", { x: 0, y: 170 }), true);
    await page.waitForFunction(() => scrollY > 0);
    for (const unsafe of [
      "<input type=password>",
      "<input type=file>",
      "<iframe></iframe>",
      "<input autocomplete=one-time-code>",
    ]) {
      await page.evaluate((html) => {
        document.body.innerHTML = html;
      }, unsafe);
      assert.equal(await act("check"), false, unsafe);
      assert.equal(await act("press", { value: "Enter" }), false, unsafe);
    }
    assert.equal(page.url(), href);
  } finally {
    await page.close();
  }
}

// Exercise the script used by the native picker as well as the simulated panel.
async function checkPicker(browser) {
  const page = await browser.newPage();
  patience(page);
  try {
    await page.setContent(
      '<form style="padding:32px"><input type="hidden" value="hidden-data"><textarea>field-data</textarea><button>Continue</button></form>',
    );
    await page.evaluate(() => {
      window.picks = [];
      window.ipc = {
        postMessage: (message) => {
          const event = JSON.parse(message);
          if (event.kind === "pick") window.picks.push(event);
        },
      };
    });
    await page.addScriptTag({
      path: fileURLToPath(new URL("../src-tauri/src/browser/page.js", import.meta.url)),
    });
    await page.evaluate(() => window.__auraBrowser.annotate(true));
    await page.locator("button").click();
    await page.locator("textarea").click();
    await page.locator("form").click({ position: { x: 10, y: 10 } });
    await page.waitForFunction(() => window.picks.length === 3);
    const picks = await page.evaluate(() => window.picks.map((pick) => pick.elements[0]));
    assert.deepEqual(
      picks.map((element) => element.tag),
      ["button", "textarea", "form"],
    );
    assert.match(picks[0].html, /Continue/);
    assert.doesNotMatch(JSON.stringify(picks), /hidden-data|field-data/);
  } finally {
    await page.close();
  }
}

/** The picker's keys, and what of them the page itself gets to hear: nothing. */
async function checkPickerKeys(browser) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  patience(page);
  try {
    await page.setContent(
      `<main style="padding:220px 0 0 340px"><section style="width:120px;height:120px;padding:20px"><p style="margin:0;height:80px">Middle</p></section></main><div style="height:3000px"></div><form><input value="typed"></form>`,
    );
    await page.evaluate(() => {
      window.heard = [];
      window.said = [];
      for (const type of ["keydown", "keyup"])
        document.addEventListener(type, (event) => window.heard.push(`${type} ${event.key}`));
      document.querySelector("form").addEventListener("submit", () => window.heard.push("submit"));
      window.ipc = { postMessage: (message) => window.said.push(JSON.parse(message)) };
    });
    await page.addScriptTag({
      path: fileURLToPath(new URL("../src-tauri/src/browser/page.js", import.meta.url)),
    });
    const said = (kind) =>
      page.evaluate((wanted) => window.said.filter((entry) => entry.kind === wanted), kind);
    const annotate = (on) => page.evaluate((value) => window.__auraBrowser.annotate(value), on);
    await annotate(true);
    // Held since the button that turned Annotate on, Enter picks nothing.
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.waitForTimeout(100);
    assert.equal((await said("pick")).length, 0, "a held Enter picks nothing");
    // With nothing under the pointer the keys start in the middle of the page, then walk.
    const picked = async (...keys) => {
      const before = (await said("pick")).length;
      for (const key of [...keys, "Enter"]) await page.keyboard.press(key);
      await page.waitForFunction(
        (count) => window.said.filter((entry) => entry.kind === "pick").length > count,
        before,
      );
      return (await said("pick")).at(-1).elements[0].tag;
    };
    assert.equal(await picked(), "p", "Enter picks what is outlined in the middle");
    assert.equal(await picked("ArrowUp", "ArrowUp"), "section", "Up goes to the parent");
    assert.equal(await picked("ArrowUp", "ArrowUp", "ArrowDown"), "section", "Down comes back");
    // Escape leaves once, however long it is held, and the page hears none of that press.
    await page.keyboard.down("Escape");
    await page.keyboard.down("Escape");
    await annotate(false);
    await page.keyboard.down("Escape");
    await page.keyboard.up("Escape");
    assert.equal((await said("annotate-exit")).length, 1, "one press leaves once");
    assert.deepEqual(
      await page.evaluate(() => window.heard.filter((entry) => !entry.startsWith("keyup"))),
      [],
      "the page hears none of the picker's keys",
    );
    assert.ok(!(await page.evaluate(() => window.heard)).includes("keyup Escape"));
    // The next press is the page's own again.
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(() => window.heard.slice(-2)), [
      "keydown Escape",
      "keyup Escape",
    ]);
    // A page that ends above the middle of the view: the keys start with all of it, and go in.
    await page.evaluate(() => {
      document.body.innerHTML = "<h1>Short</h1>";
      scrollTo(0, 0);
    });
    await annotate(true);
    assert.equal(await picked("ArrowDown"), "body", "nothing in the middle: the page itself");
    assert.equal(await picked("ArrowDown", "ArrowDown"), "h1", "Down goes into it");
    await annotate(false);
  } finally {
    await page.close();
  }
}

/** Writes down when what `gone` describes came about, and when Escape was pressed last. */
const watchPresses = (page, gone) =>
  page.evaluate((gone) => {
    window.presses = { gone: 0, at: 0 };
    let is = document.querySelector(gone) !== null;
    new MutationObserver(() => {
      const was = is;
      is = document.querySelector(gone) !== null;
      if (is && !was) window.presses.gone = performance.now();
    }).observe(document, { attributes: true, childList: true, subtree: true });
    const press = (event) => {
      if (event.key === "Escape") window.presses.at = event.timeStamp;
    };
    window.addEventListener("keydown", press, true);
  }, gone);

/** Whether the last press came so soon after that that it is still about the one before it. */
const straightAfter = (page) => page.evaluate(() => window.presses.at - window.presses.gone < 350);

/** The window does nothing at all for `ms` once Escape is pressed. */
const standStill = (page, ms) =>
  page.evaluate((ms) => {
    const stand = (event) => {
      if (event.key !== "Escape") return;
      window.removeEventListener("keydown", stand, true);
      const until = performance.now() + ms;
      while (performance.now() < until);
    };
    window.addEventListener("keydown", stand, true);
  }, ms);

/**
 * Settings hides the chat, which therefore never hears the press that closes it: until 27 December
 * 2026 the second of two quick ones stopped the agent.
 */
async function checkSettingsEscape(browser, url, engine) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  patience(page);
  try {
    await page.goto(`${url}/?preview=film`);
    const message = page.getByTestId("composer-input");
    const settings = page.locator(".settings-main");
    const stops = () => page.evaluate(() => [...window.browserFixture.stops]);
    // A chat whose agent is at work.
    await page.locator("[data-test-chat-id]", { hasText: "Trim the silences" }).click();
    await page.getByTestId("composer-stop").waitFor();
    await watchPresses(page, ".app-view:not([hidden])");
    for (let turn = 0; ; turn += 1) {
      await page.getByTestId("sidebar-settings").click();
      await settings.waitFor();
      await page.keyboard.press("Escape");
      await settings.waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      if (await straightAfter(page)) break;
      assert.ok(turn < 5, `${engine}: this computer never pressed Escape twice in Settings`);
      await page.evaluate(() => window.browserFixture.stops.splice(0));
    }
    assert.deepEqual(
      await stops(),
      [],
      `${engine}: the second Escape in Settings reached the agent`,
    );
    // A press by itself still stops the turn.
    await message.focus();
    await escapeByItself(page);
    await until(async () => (await stops()).length > 0, `${engine}: Escape in the chat`);
    assert.deepEqual(await stops(), ["interrupt"], `${engine}: Escape in the chat stops the turn`);
  } finally {
    await page.close();
  }
}

/**
 * Annotate's keys with an agent at work (owner, 23 December 2026: Escape "actually just exits the
 * agent"): wherever the keyboard is, Escape closes the note, then leaves Annotate, one step a press,
 * and the agent hears none of it. In the chat, Escape still stops the turn.
 */
async function checkAnnotateKeys(browser, url, engine) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  patience(page);
  try {
    await page.goto(`${url}/?preview=browser&running=1&late`);
    await until(() => frameShown(page), "The browser is ready for Annotate");
    const toggle = page.getByTestId("browser-annotate");
    const message = page.getByTestId("composer-input");
    const note = page.getByTestId("browser-note");
    const field = note.getByRole("textbox");
    const stops = () => page.evaluate(() => [...window.browserFixture.stops]);
    const state = (on, label) =>
      until(
        async () => (await toggle.getAttribute("aria-pressed")) === String(on),
        `${engine}: Annotate is ${on ? "on" : "off"} ${label}`,
      );
    const inPage = (label) =>
      until(
        () => page.evaluate(() => document.activeElement?.matches("iframe[data-fixture-page]")),
        `${engine}: the page has the keyboard ${label}`,
      );
    const pick = async () => {
      await page.evaluate(() => window.browserFixture.pick(".hero .cta"));
      await note.waitFor();
    };
    const start = async () => {
      await toggle.click();
      await state(true, "after its button");
      await inPage("as Annotate starts");
    };
    const release = () =>
      page.evaluate(
        () => document.activeElement instanceof HTMLElement && document.activeElement.blur(),
      );

    // People press it twice: the second finds nothing to leave, and must not find the agent. That is
    // counted from when Annotate was seen to be off. Where this computer itself took so long over
    // the second that it is one of its own, both are asked again.
    await watchPresses(page, '[data-testid="browser-annotate"][aria-pressed="false"]');
    const twice = async (place, go, leave) => {
      for (let turn = 0; ; turn += 1) {
        await start();
        await go();
        await leave();
        await state(false, `after Escape ${place}`);
        await page.keyboard.press("Escape");
        if (await straightAfter(page)) break;
        assert.ok(turn < 5, `${engine}: this computer never pressed Escape twice ${place}`);
        await page.evaluate(() => window.browserFixture.stops.splice(0));
      }
      assert.deepEqual(
        await stops(),
        [],
        `${engine}: the second Escape ${place} reached the agent`,
      );
    };
    // Escape with the keyboard in the page, on the button, in the message box, and nowhere.
    const places = {
      "in the page": () => {},
      "on the button": () => toggle.focus(),
      "in the message box": () => message.click(),
      nowhere: release,
    };
    const press = () => page.keyboard.press("Escape");
    for (const [place, go] of Object.entries(places)) await twice(place, go, press);
    // Whoever sees nothing happen presses again: on a window that stands still over the first press,
    // and where the page takes its time to end Annotate.
    await twice("on a window that stood still", places["in the message box"], async () => {
      await standStill(page, 600);
      await press();
    });
    const held = async () => {
      await message.click();
      await page.evaluate(() => window.lateAnswers.hold());
    };
    await twice("where Annotate ends late", held, async () => {
      await press();
      await page.waitForTimeout(600);
      await page.evaluate(() => window.lateAnswers.release());
    });

    // The note first, then Annotate, from the note's field, its buttons and the held page.
    const inNote = {
      "its field": () => field.click(),
      "its button": () => note.getByRole("button", { name: "Details" }).click(),
      "the held page": async () => {
        const box = await page.getByTestId("browser-page").boundingBox();
        await field.fill("Rounder");
        await page.mouse.click(box.x + box.width / 2, box.y + box.height - 20);
        assert.ok(
          await field.evaluate((el) => el === document.activeElement),
          `${engine}: pressing the held page leaves the keyboard in the note`,
        );
      },
      nowhere: release,
    };
    for (const [place, go] of Object.entries(inNote)) {
      await start();
      await pick();
      await go();
      await page.keyboard.press("Escape");
      await note.waitFor({ state: "detached" });
      await state(true, `after Escape in the note (${place})`);
      await inPage(`again after the note (${place})`);
      await page.keyboard.press("Escape");
      await state(false, `after the second Escape (${place})`);
    }

    // Held down, it closes the note and stops there.
    await start();
    await pick();
    for (let repeat = 0; repeat < 6; repeat += 1) {
      await page.keyboard.down("Escape");
      await page.waitForTimeout(40);
    }
    await page.keyboard.up("Escape");
    await note.waitFor({ state: "detached" });
    await state(true, "after a held Escape");

    // Its shortcut leaves from the message box too, and nothing else hears it.
    await page.evaluate(() => {
      window.unanswered = [];
      window.addEventListener("keydown", (event) => {
        if (!event.defaultPrevented) window.unanswered.push(event.key);
      });
    });
    await message.click();
    await page.keyboard.press("Control+Shift+D");
    await state(false, "after its shortcut");
    assert.deepEqual(
      await page.evaluate(() => window.unanswered.filter((key) => key.toLowerCase() === "d")),
      [],
      `${engine}: the Device pane's shortcut stayed quiet`,
    );

    // The pane's own controls: Escape there is not the agent's either.
    await page.getByRole("button", { name: "Reload" }).press("Escape");
    assert.deepEqual(
      await stops(),
      [],
      `${engine}: a key pressed while annotating reached the agent`,
    );

    // From the keyboard alone: start, walk, pick, write, send, and the page has the keyboard again.
    await toggle.focus();
    await page.keyboard.press("Enter");
    await state(true, "from the keyboard");
    await inPage("as Annotate starts from the keyboard");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await note.waitFor();
    await page.keyboard.type("More room here");
    await page.keyboard.press("Enter");
    await note.waitFor({ state: "detached" });
    const sent = await page.evaluate(() => window.browserFixture.sent.at(-1));
    assert.equal(sent.annotations[0].note, "More room here");
    await inPage("after a note is sent");
    await page.keyboard.press("Escape");
    await state(false, "at the end");
    assert.deepEqual(await stops(), [], `${engine}: annotating by keyboard reached the agent`);

    // Already back in the chat when the page is on screen again: the message box keeps the keyboard.
    await start();
    await pick();
    await page.evaluate(() => {
      const key = { key: "Escape", bubbles: true, cancelable: true };
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", key));
      document.querySelector('[data-testid="composer-input"]').focus();
    });
    await note.waitFor({ state: "detached" });
    await until(() => frameShown(page), `${engine}: the page is back after the note`);
    await page.waitForTimeout(200);
    await page.keyboard.type("moved on");
    assert.equal(await message.inputValue(), "moved on", `${engine}: the message box kept it`);
    await message.fill("");
    await page.keyboard.press("Escape");
    await state(false, "from the message box");

    // A page can ask for Annotate by itself. The keyboard stays with the person: nothing they type
    // in the chat may reach the page, also after a note they did not ask for is closed.
    const given = () => page.evaluate(() => window.browserFixture.focused.length);
    const ask = () =>
      page.evaluate(() => {
        const { ipc } = window.browserFixture.page().defaultView;
        ipc.postMessage(JSON.stringify({ kind: "key", action: "annotate" }));
      });
    const before = await given();
    await message.click();
    await ask();
    await state(true, "when the page asks for it");
    await page.keyboard.type("still mine");
    assert.equal(await message.inputValue(), "still mine", `${engine}: the chat kept the keyboard`);
    await pick();
    await page.keyboard.press("Escape");
    await note.waitFor({ state: "detached" });
    await page.waitForTimeout(200);
    assert.equal(await given(), before, `${engine}: a page that asks never gets the keyboard`);
    await page.keyboard.press("Escape");
    await state(false, "after Escape, with the keyboard still here");
    assert.deepEqual(await stops(), [], `${engine}: leaving it did not reach the agent`);
    await message.fill("");

    // In the app a page is a window of its own, which keeps the keyboard when it is hidden. So the
    // note asks for it, once, and a page that really had it goes on with it after the note.
    const taken = () => page.evaluate(() => [...window.browserFixture.taken]);
    const says = (action) =>
      page.evaluate((said) => {
        window.browserFixture.pageHasKeyboard = true;
        const { ipc } = window.browserFixture.page().defaultView;
        ipc.postMessage(JSON.stringify({ kind: "key", action: said }));
      }, action);
    const asked = (await taken()).length;
    const handed = await given();
    await says("annotate");
    await state(true, "after its shortcut in the page");
    await pick();
    await until(
      async () => (await taken()).slice(asked).includes(true),
      `${engine}: the note takes the keyboard out of the page`,
    );
    await page.waitForTimeout(200);
    const once = (await taken()).length;
    await page.keyboard.type("Rounder");
    assert.equal(await field.inputValue(), "Rounder", `${engine}: the note has the keyboard`);
    await page.waitForTimeout(100);
    assert.equal((await taken()).length, once, `${engine}: the note asks for the keyboard once`);
    await page.keyboard.press("Escape");
    await note.waitFor({ state: "detached" });
    await until(async () => (await given()) === handed + 1, `${engine}: the page goes on after it`);
    await page.keyboard.press("Escape");
    await state(false, "after the note of a pick in the page");

    // The address bar, asked for in the page, takes it too.
    await says("address");
    await until(
      async () => (await taken()).length > once && (await taken()).at(-1) === true,
      `${engine}: the address bar takes the keyboard out of the page`,
    );
    assert.ok(
      await page.evaluate(() => document.activeElement?.matches(".browser-address-input")),
      `${engine}: the address bar has the focus`,
    );
    // The bar rests once it is left, by Escape or with an address, and the page has the keyboard.
    const bar = page.getByRole("combobox", { name: "Address and search" });
    const rests = async (key, label) => {
      const before = await given();
      await page.keyboard.press(key);
      await until(async () => (await given()) === before + 1, `${engine}: the page's ${label}`);
      await page.waitForTimeout(100);
      assert.equal(
        await page.locator(".browser-address[data-editing]").count(),
        0,
        `${engine}: the address bar rests ${label}`,
      );
    };
    await rests("Escape", "after Escape in the address bar");
    assert.deepEqual(await stops(), [], `${engine}: none of this reached the agent`);
    await bar.fill("localhost:3104/pricing");
    await rests("Enter", "after an address");
    // The window comes back from the page to the field it had last, by a press in the chat: what is
    // written then is the agent's, and the bar must not take it.
    await page.evaluate(() => {
      document.querySelector(".browser-address-input").focus();
      document.querySelector('[data-testid="composer-input"]').focus();
    });
    await page.waitForTimeout(100);
    await page.keyboard.type("For the agent");
    assert.equal(await message.inputValue(), "For the agent", `${engine}: the chat has the words`);
    await message.fill("");

    // A dialog over the chat closes on Escape, whether or not it has the focus. The press straight
    // after it is one more for the dialog, though the message box has the keyboard again by then.
    await page.waitForTimeout(500);
    await message.click();
    await page.evaluate(() => {
      const dialog = document.createElement("dialog");
      dialog.className = "test-dialog";
      document.body.append(dialog);
      dialog.showModal();
    });
    await release();
    await page.keyboard.press("Escape");
    await until(
      () => page.evaluate(() => !document.querySelector(".test-dialog")?.open),
      `${engine}: Escape closes the dialog`,
    );
    await page.keyboard.press("Escape");
    assert.deepEqual(await stops(), [], `${engine}: the dialog's Escape reached the agent`);
    await page.evaluate(() => document.querySelector(".test-dialog")?.remove());

    // And the agent still has its own Escape, in the chat.
    await message.click();
    await escapeByItself(page);
    await until(async () => (await stops()).length > 0, `${engine}: Escape in the chat`);
    assert.deepEqual(await stops(), ["interrupt"], `${engine}: Escape in the chat stops the turn`);
  } finally {
    await page.close();
  }

  // Over the whole window the chat is out of sight: a sent note says so.
  const wide = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  patience(wide);
  try {
    await wide.goto(`${url}/?preview=browser&full=1`);
    await until(() => frameShown(wide), "The browser fills the window");
    await wide.getByTestId("browser-annotate").click();
    await wide.evaluate(() => window.browserFixture.pick(".hero .cta"));
    const field = wide.getByTestId("browser-note").getByRole("textbox");
    await field.fill("Green, please");
    await field.press("Enter");
    await wide.getByText("Sent to Claude Code.", { exact: true }).waitFor();
  } finally {
    await wide.close();
  }
}

async function checkAnnotateMode(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
  });
  patience(page);
  try {
    await page.goto(`${url}/?preview=browser`);
    await until(() => frameShown(page), "The browser is ready for Annotate");
    const toggle = page.getByTestId("browser-annotate");
    const help = page.locator(".browser-pick-help");
    const viewport = page.getByTestId("browser-page");
    const before = await viewport.boundingBox();
    // Record actual transitions so a slow machine cannot miss the first frame.
    await page.evaluate(() => {
      window.transitions = [];
      document.addEventListener("transitionrun", (event) => {
        if (event.propertyName !== "transform") return;
        if (event.target.matches(".browser-pick-help")) window.transitions.push("hint");
        if (event.target.matches(".browser-annotate-icon svg")) window.transitions.push("icon");
      });
    });
    for (const active of [true, false]) {
      await page.evaluate(() => {
        window.transitions = [];
      });
      await toggle.click();
      await page.waitForFunction(() =>
        ["icon", "hint"].every((item) => window.transitions.includes(item)),
      );
      await help.evaluate((el) =>
        Promise.all(el.getAnimations().map((animation) => animation.finished)),
      );
      assert.equal(await toggle.getAttribute("aria-pressed"), String(active));
      assert.equal(await help.evaluate((el) => getComputedStyle(el).opacity), active ? "1" : "0");
      assert.deepEqual(await viewport.boundingBox(), before);
    }
    await page.evaluate(() => {
      document.documentElement.dataset.motion = "off";
    });
    await toggle.click();
    await page.getByTestId("browser-annotate-hint").waitFor();
    assert.equal(await help.evaluate((el) => el.getAnimations().length), 0);
    assert.deepEqual(await viewport.boundingBox(), before);
  } finally {
    await page.close();
  }
}

/**
 * The page over the panel is placed by looking, for nothing tells that an element moved or that
 * something opened in front of it. While nothing happens that must not ask for a frame: looked for in
 * each one, an open browser had the engine draw sixty a second for a page that stood still. What moves
 * by itself, with no press before it, is found all the same, and a drag is followed as it goes.
 */
async function checkStillPane(browser, url, engine) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  patience(page);
  try {
    await page.addInitScript(() => {
      const ask = window.requestAnimationFrame;
      window.framesAsked = 0;
      window.requestAnimationFrame = (go) => {
        window.framesAsked += 1;
        return ask.call(window, go);
      };
    });
    await page.goto(`${url}/?preview=browser`);
    await until(() => frameShown(page), `${engine}: the page shows over the panel`);
    const asked = async (ms) => {
      const before = await page.evaluate(() => window.framesAsked);
      await page.waitForTimeout(ms);
      return (await page.evaluate(() => window.framesAsked)) - before;
    };
    // What the page itself still has to settle asks for some at first.
    await until(
      async () => (await asked(1000)) <= 2,
      `${engine}: an open browser stands still`,
      15000,
    );
    /** Whether the page lies over its place in the panel. */
    const inPlace = () =>
      page.evaluate(() => {
        const last = window.browserFixture.placements.at(-1);
        const box = document.querySelector("[data-testid=browser-page]").getBoundingClientRect();
        return (
          last.visible &&
          Math.abs(last.rect.x - box.x) < 1 &&
          Math.abs(last.rect.y - box.y) < 1 &&
          Math.abs(last.rect.width - box.width) < 1 &&
          Math.abs(last.rect.height - box.height) < 1
        );
      });
    assert.ok(await inPlace(), `${engine}: the page lies over its place`);
    // Dragged, the page goes along at every step of the way. First with something else that moves the
    // panel and does not draw it anew: only the drag itself tells of that one.
    const grip = { x: 60, y: 60 };
    await page.evaluate(({ x, y }) => {
      const panel = document.querySelector("[data-testid=browser-panel]");
      const handle = document.createElement("div");
      handle.id = "elsewhere";
      handle.style.cssText = `position:fixed;left:${x - 20}px;top:${y - 20}px;width:40px;height:40px;z-index:99`;
      handle.addEventListener("pointerdown", (event) => handle.setPointerCapture(event.pointerId));
      handle.addEventListener("pointermove", (event) => {
        if (event.buttons) panel.style.marginTop = `${event.clientY - y}px`;
      });
      document.body.append(handle);
    }, grip);
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    for (const by of [30, 90, 60, 0]) {
      await page.mouse.move(grip.x, grip.y + by, { steps: 3 });
      await until(inPlace, `${engine}: the page goes along with a drag elsewhere`, 1000);
    }
    await page.mouse.up();
    await page.evaluate(() => document.getElementById("elsewhere").remove());
    // Then with its own edge.
    const divider = await page.getByRole("separator", { name: "Resize the browser" }).boundingBox();
    const [x, y] = [divider.x + divider.width / 2, divider.y + divider.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const by of [30, 80, 130, 60, -40]) {
      await page.mouse.move(x - by, y, { steps: 3 });
      await until(inPlace, `${engine}: the page goes along with a drag`, 1000);
    }
    await page.mouse.up();
    // And by itself, with no press before it.
    const nudge = (by) =>
      page.evaluate((px) => {
        document.querySelector("[data-testid=browser-panel]").style.marginTop = px;
      }, by);
    for (const by of ["40px", ""]) {
      await nudge(by);
      await until(inPlace, `${engine}: the page goes along when its panel is moved`, 1500);
    }
    // Something shows in front of the page by itself, and goes again.
    await page.evaluate(() => {
      const box = document.querySelector("[data-testid=browser-page]").getBoundingClientRect();
      const note = document.createElement("div");
      note.id = "in-front";
      note.setAttribute("data-over-browser", "");
      note.style.cssText = `position:fixed;left:${box.x + 20}px;top:${box.y + 20}px;width:80px;height:40px`;
      document.body.append(note);
    });
    await until(async () => !(await frameShown(page)), `${engine}: the page makes way`, 2000);
    await page.evaluate(() => document.getElementById("in-front").remove());
    await until(() => frameShown(page), `${engine}: the page is back`, 2000);
    await until(
      async () => (await asked(1000)) <= 2,
      `${engine}: and it stands still again`,
      15000,
    );
  } finally {
    await page.close();
  }
}

export async function checkBrowser(browser, url, out, engine) {
  await checkStillPane(browser, url, engine);
  await checkPicker(browser);
  await checkBotPage(browser);
  await checkPickerKeys(browser);
  await checkAnnotateMode(browser, url);
  await checkAnnotateKeys(browser, url, engine);
  await checkSettingsEscape(browser, url, engine);
  for (const theme of ["light", "dark"]) {
    const label = `${engine} ${theme}`;
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      patience(page);
      const errors = [];
      uncaught(page, errors);
      await page.goto(`${url}/?preview=browser&theme=${theme}`);
      const panel = page.getByTestId("browser-panel");
      await panel.waitFor();
      await until(() => frameShown(page), `${label}: the page shows over the panel`);
      const address = page.getByRole("combobox", { name: "Address and search" });
      assert.match(await address.inputValue(), /localhost:3104/, `${label}: the address shows`);
      await axe(page, `${label} page`);
      const divider = page.getByRole("separator", { name: "Resize the browser" });
      const chat = page.locator(".chat-conversation").first();
      const original = await panel.boundingBox();
      const conversation = await chat.boundingBox();
      const box = await divider.boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 100, y, { steps: 8 });
      assert.ok(
        Math.abs((await panel.boundingBox()).width - original.width - 100) < 2,
        "browser grows during drag",
      );
      assert.ok(
        Math.abs((await chat.boundingBox()).width - conversation.width + 100) < 2,
        "chat shrinks during drag",
      );
      await page.mouse.move(x + 80, y, { steps: 6 });
      await page.mouse.up();
      assert.ok(
        Math.abs((await panel.boundingBox()).width - original.width + 80) < 2,
        "drag across native area",
      );
      const savedWidth = (await panel.boundingBox()).width;
      const position = await divider.boundingBox();
      await page.mouse.move(position.x + position.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(x - 45, y, { steps: 4 });
      await page.keyboard.press("Escape");
      await page.mouse.up();
      assert.ok(
        Math.abs((await panel.boundingBox()).width - savedWidth) < 2,
        "Escape cancels a drag",
      );
      await divider.press("ArrowLeft");
      assert.ok((await panel.boundingBox()).width > original.width - 80);
      await divider.press("End");
      assert.ok((await chat.boundingBox()).width >= 359);
      await divider.dblclick();
      assert.ok(Math.abs((await panel.boundingBox()).width - (await chat.boundingBox()).width) < 2);
      await page.setViewportSize({ width: 960, height: 640 });
      await divider.waitFor({ state: "detached" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await divider.waitFor();
      await until(() => frameShown(page), "native page returns after narrow window");
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-page.png`) });

      // Anything over the page hides it; its picture stands in until it closes.
      await page.locator(".browser-menu > summary").click();
      await until(async () => !(await frameShown(page)), `${label}: the menu hides the page`);
      assert.equal(
        await panel.locator(".browser-picture img").count(),
        1,
        `${label}: the picture stands in`,
      );
      assert.equal(
        await page
          .getByTestId("browser-page")
          .evaluate((node) => getComputedStyle(node).borderRadius),
        "0px",
        `${label}: with the page's own square corners`,
      );
      await page.keyboard.press("Escape");
      await until(() => frameShown(page), `${label}: the page shows again`);

      // A new tab opens on the start page; an address loads in it; closing it comes back.
      await page.getByRole("button", { name: "New tab", exact: true }).click();
      await page.getByTestId("browser-start").waitFor();
      await axe(page, `${label} start page`);
      await address.fill("example.com");
      await address.press("Enter");
      await until(
        async () => (await panel.locator(".browser-tab").count()) === 2 && (await frameShown(page)),
        `${label}: the typed address loads`,
      );
      await panel.locator(".browser-tab[data-active] .browser-tab-close").click();
      await until(
        async () => (await panel.locator(".browser-tab").count()) === 1,
        `${label}: the tab closes`,
      );

      // Entering Annotate must not move the page under the pointer, even for a frame.
      const viewport = page.getByTestId("browser-page");
      const bounds = await viewport.boundingBox();
      const annotate = page.getByTestId("browser-annotate");
      await annotate.click();
      const help = page.getByTestId("browser-annotate-hint");
      await help.waitFor();
      assert.equal(await annotate.getAttribute("aria-pressed"), "true");
      assert.equal(await help.evaluate((el) => el.getAnimations().length), 0, "reduced motion");
      assert.deepEqual(await viewport.boundingBox(), bounds);
      // Where the element is on screen as the page shows, before the note freezes it.
      await until(() => frameShown(page), "The selected tab is visible");
      const element = await page.evaluate(() => {
        const frame = window.browserFixture.page()?.defaultView?.frameElement;
        const box = frame?.contentDocument?.querySelector(".hero .cta")?.getBoundingClientRect();
        const at = frame?.getBoundingClientRect();
        return box && at ? { x: at.x + box.x, y: at.y + box.y, width: box.width } : null;
      });
      await page.frameLocator("iframe[data-fixture-page]:visible").locator(".hero .cta").click();
      const note = page.getByTestId("browser-note");
      await note.waitFor();
      assert.equal(await panel.locator(".browser-mark").count(), 1, `${label}: one mark`);
      assert.equal(
        await panel.locator(".browser-picture-frame img").count(),
        1,
        `${label}: the picture is the page's`,
      );
      assert.ok(await page.getByTestId("browser-note-hint").isVisible(), `${label}: its hint`);
      assert.deepEqual(await viewport.boundingBox(), bounds);
      const mark = await panel.locator(".browser-mark").boundingBox();
      assert.ok(
        mark && element && Math.abs(mark.x - element.x) < 3 && Math.abs(mark.y - element.y) < 3,
        `${label}: the mark sits on the element (${JSON.stringify({ mark, element })})`,
      );
      await axe(page, `${label} note`);
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-note.png`) });
      const field = note.getByRole("textbox");
      await field.fill("Make the button match the brand");
      await note.getByRole("button", { name: /^Send to / }).click();
      await note.waitFor({ state: "detached" });
      const sent = await page.evaluate(() => window.browserFixture.sent.at(-1));
      assert.equal(sent.text, "");
      assert.equal(sent.annotations[0].note, "Make the button match the brand");
      assert.match(sent.annotations[0].label, /Start free · Button/);
      assert.match(sent.annotations[0].details, /HTML: <button/);
      assert.ok(sent.annotations[0].image);
      assert.deepEqual(sent.attachments, []);
      const sentMessage = page
        .locator(".chat-user-wrap")
        .filter({ hasText: sent.annotations[0].note })
        .first();
      await sentMessage.locator(".annotation-card img").waitFor();
      assert.equal(await sentMessage.getByTestId("prompt-text").count(), 0);
      assert.equal(
        await sentMessage.locator(".annotation-note").textContent(),
        sent.annotations[0].note,
      );
      assert.doesNotMatch(await sentMessage.textContent(), /Selector:|<button/);
      assert.equal(await sentMessage.locator(".chat-image-gallery").count(), 0);
      await until(() => frameShown(page), `${label}: the page shows after sending`);

      // Settings stands over the chats, which stay mounted behind it without a box (App.tsx). As
      // they show again a note by the page's edge is in its place from the first frame: it had
      // forgotten its own size, and stood beside it.
      await page.evaluate(() => window.browserFixture.pick(".card:last-child h2"));
      await note.waitFor();
      const back = await page.evaluate(async () => {
        const chats = document.querySelector(".chat-main");
        const at = () => {
          const box = document.querySelector("[data-testid=browser-note]").getBoundingClientRect();
          return [Math.round(box.x), Math.round(box.y)].join();
        };
        const frame = () => new Promise(requestAnimationFrame);
        const [before, seen] = [at(), []];
        const moment = () => new Promise((done) => setTimeout(done, 100));
        chats.toggleAttribute("hidden", true);
        await moment();
        // The agent looks at the page meanwhile, which draws the pane again.
        window.browserFixture.agent("Reading the page", false);
        await moment();
        window.browserFixture.agent(null, false);
        await moment();
        chats.toggleAttribute("hidden", false);
        // Each frame as it was painted: its place is read once the next one begins.
        await frame();
        for (let turn = 0; turn < 5; turn += 1) {
          await new Promise((done) => setTimeout(done));
          seen.push(at());
          await frame();
        }
        return { before, seen };
      });
      assert.deepEqual(new Set(back.seen), new Set([back.before]), `${label}: the note moves`);
      await field.press("Escape");
      await note.waitFor({ state: "detached" });

      // Leaving Annotate takes its picture away 80 ms later. A pick that comes just then, in a busy
      // moment, keeps its own: it stood over an empty page.
      const drawn = await page.evaluate(async () => {
        const tab = document.querySelector("iframe[data-fixture-page]").dataset.fixturePage;
        const pressed = performance.now();
        document.querySelector("[data-testid=browser-annotate]").click();
        await new Promise((done) => setTimeout(done, 40));
        while (performance.now() < pressed + 140);
        window.browserFixture.emit({
          type: "pick",
          chat_id: "browser-chat",
          tab_id: tab,
          pick: {
            mode: "element",
            url: "http://localhost:3104/",
            title: "Pricing",
            viewport: { width: 700, height: 600, dpr: 1 },
            elements: [],
            screenshot:
              "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==",
          },
        });
        await new Promise((done) => setTimeout(done, 200));
        return document.querySelectorAll(".browser-picture-frame img").length;
      });
      assert.equal(drawn, 1, `${label}: a pick has its picture in a busy moment`);
      await field.press("Escape");
      await note.waitFor({ state: "detached" });
      await annotate.click();
      await help.waitFor();

      // A note belongs to its selection. Existing prose stays separate throughout.
      const composer = page.getByTestId("composer-input");
      const ownText = "Keep the current spacing.";
      await composer.fill(ownText);
      await page.evaluate(() => window.browserFixture.pick(".card h2"));
      await note.waitFor();
      await page.evaluate(() => window.browserFixture.pick(".hero .cta", true));
      await note.getByText("2 elements").waitFor();
      await note.getByRole("button", { name: /Take Start free/ }).click();
      await note.getByRole("button", { name: "Details" }).click();
      await note.locator("pre").waitFor();
      await note.getByRole("button", { name: "Details" }).click();
      await field.fill("Larger headings");
      await note.getByRole("button", { name: "Add to chat" }).click();
      await note.waitFor({ state: "detached" });
      assert.equal(await composer.inputValue(), ownText);
      const cards = page.locator(".chat-composer .annotation-card");
      const first = cards.first();
      await first.locator("img").waitFor();
      assert.equal(await first.locator(".annotation-note").textContent(), "Larger headings");
      await axe(page, label, ".chat-composer .annotation-card");
      await first.getByRole("button", { name: /View selection/ }).click();
      const selectionDialog = page
        .getByRole("dialog")
        .filter({ has: page.locator(".annotation-description") });
      await selectionDialog.locator("img").waitFor();
      assert.deepEqual(await aside(selectionDialog), [], `${label}: the selection's rows`);
      await selectionDialog.getByText("Details", { exact: true }).click();
      await selectionDialog.getByText("Selector", { exact: true }).waitFor();
      assert.match(await selectionDialog.locator("pre").textContent(), /<h2/);
      assert.equal(await selectionDialog.locator("pre h2").count(), 0);
      await page.keyboard.press("Escape");
      await first.getByRole("button", { name: /Edit note/ }).click();
      const edit = selectionDialog.getByRole("textbox");
      await edit.fill("Discard this");
      assert.deepEqual(await aside(selectionDialog), [], `${label}: the note's rows`);
      await page.keyboard.press("Escape");
      assert.equal(await first.locator(".annotation-note").textContent(), "Larger headings");
      await first.getByRole("button", { name: /Edit note/ }).click();
      const revised = "Increase the font size.\nKeep the weight.";
      await edit.fill(revised);
      await selectionDialog.getByRole("button", { name: "Save note" }).click();
      assert.equal(await first.locator(".annotation-note").textContent(), revised);
      await until(() => frameShown(page), "The page returns after editing");
      await page.evaluate(() => window.browserFixture.pick(".hero .cta"));
      await field.fill("Change the button");
      await note.getByRole("button", { name: "Add to chat" }).click();
      await note.waitFor({ state: "detached" });
      assert.equal(await cards.count(), 2);
      await cards
        .last()
        .getByRole("button", { name: /Remove selection/ })
        .click();
      assert.equal(await cards.count(), 1);
      assert.equal(await composer.inputValue(), ownText);
      await page.evaluate(() => window.browserFixture.pick(".hero .cta"));
      await field.fill("Keep this one green");
      await note.getByRole("button", { name: "Add to chat" }).click();
      await note.waitFor({ state: "detached" });
      await composer.press("Enter");
      const message = page.locator(".chat-user-wrap").filter({ hasText: ownText });
      await message.locator(".annotation-card img").nth(1).waitFor();
      assert.equal(await message.getByTestId("prompt-text").textContent(), ownText);
      assert.deepEqual(await message.locator(".annotation-note").allTextContents(), [
        revised,
        "Keep this one green",
      ]);
      assert.equal(await message.locator(".chat-image-gallery").count(), 0);
      assert.equal(await cards.count(), 0);
      const submitted = await page.evaluate(() => window.browserFixture.sent.at(-1));
      assert.equal(submitted.text, ownText);
      assert.deepEqual(
        submitted.annotations.map((a) => a.note),
        [revised, "Keep this one green"],
      );
      assert.match(submitted.annotations[0].details, /<h2/);
      assert.match(submitted.annotations[1].details, /<button/);
      assert.notEqual(submitted.annotations[0].image, submitted.annotations[1].image);
      await message
        .getByRole("button", { name: /HTML and details/ })
        .last()
        .click();
      await selectionDialog.locator("pre").waitFor();
      assert.match(await selectionDialog.locator("pre").textContent(), /<button/);
      await page.keyboard.press("Escape");
      await page.getByTestId("browser-annotate").click();
      await page.getByTestId("browser-annotate-hint").waitFor({ state: "detached" });
      assert.deepEqual(await viewport.boundingBox(), bounds);

      // Notices: a download, another program's link, a blocked pop-up that opens as a tab.
      const emit = (event) => page.evaluate((value) => window.browserFixture.emit(value), event);
      const tab = await page.evaluate(
        () => document.querySelector("iframe[data-fixture-page]")?.dataset.fixturePage,
      );
      await emit({
        type: "download",
        chat_id: "browser-chat",
        tab_id: tab,
        url: "http://localhost:3104/report.pdf",
        file: "C:/Users/me/Downloads/report.pdf",
        state: "done",
      });
      await page.getByText("Downloaded report.pdf to your Downloads folder.").waitFor();
      await emit({
        type: "outside",
        chat_id: "browser-chat",
        tab_id: tab,
        url: "mailto:team@acme.test",
      });
      await page.getByText("This page wants to open mailto", { exact: false }).waitFor();
      await emit({
        type: "blocked",
        chat_id: "browser-chat",
        tab_id: tab,
        url: "https://ads.example.com/",
      });
      const blocked = page.locator(".browser-notice");
      await blocked.getByText("This page tried to open a window", { exact: false }).waitFor();
      await axe(page, `${label} notice`);
      await blocked.getByRole("button", { name: "Open as a tab" }).click();
      await until(
        async () => (await panel.locator(".browser-tab").count()) === 2,
        `${label}: the blocked window opens as a tab`,
      );
      await panel.locator(".browser-tab[data-active] .browser-tab-close").click();

      // An agent at work shows in the panel.
      await page.evaluate(() => window.browserFixture.agent("Clicking e3", true));
      await page.getByTestId("browser-agent").waitFor();
      await page.evaluate(() => window.browserFixture.agent(null));
      await page.getByTestId("browser-agent").waitFor({ state: "detached" });

      // History, from the menu: searchable, each page removable.
      await page.locator(".browser-menu > summary").click();
      await page.locator(".browser-menu").getByRole("button", { name: "History" }).click();
      const history = page.getByTestId("browser-history");
      await history.waitFor();
      await axe(page, `${label} history`);
      // Its field starts under the tabs, its close button stands under the pane's own.
      const edge = (part, side) =>
        part.evaluate((node, side) => node.getBoundingClientRect()[side], side);
      const close = page.getByRole("button", { name: "Close the browser", exact: true });
      const own = page.getByRole("button", { name: "Close history" });
      const search = history.locator(".browser-history-search");
      assert.equal(await edge(own, "right"), await edge(close, "right"), `${label}: close history`);
      assert.equal(
        await edge(search, "left"),
        await edge(page.locator(".browser-tabs > *").first(), "left"),
        `${label}: search history`,
      );
      const rows = () => history.locator(".browser-history-row").count();
      const before = await rows();
      assert.ok(before > 0, `${label}: history lists pages`);
      await history.locator(".browser-history-remove").first().click();
      await until(async () => (await rows()) === before - 1, `${label}: a page comes off`);
      await own.click();
      assert.deepEqual(errors, [], `${label}: no page errors`);

      // Browser use on its own Settings page, with what agents get said outright.
      await page.goto(`${url}/?preview=customize&theme=${theme}`);
      await page
        .getByRole("navigation", { name: "Settings sections" })
        .getByRole("button", { name: "Browser", exact: true })
        .click();
      const card = page.getByTestId("plugins-universal");
      await card.waitFor();
      await card.getByRole("heading", { name: "Tools for agents", exact: true }).waitFor();
      await card.getByText("Exposed to every AI agent", { exact: false }).waitFor();
      await card.getByText("On for every agent", { exact: true }).waitFor();
      assert.equal(
        await card
          .getByRole("list", { name: "Browser tools agents get" })
          .getByRole("listitem")
          .count(),
        14,
        `${label}: every browser tool is listed`,
      );
      await axe(page, `${label} universal plugins`, "[data-testid=plugins-universal]");
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-universal.png`) });
      const toggle = page.getByTestId("plugins-browser");
      assert.ok(await toggle.isChecked(), `${label}: Browser use is on`);
      await toggle.click();
      await card.getByText("Off for every agent:", { exact: false }).waitFor();
      assert.equal(await card.getByText("Browsing history").count(), 0, `${label}: settings go`);
      assert.equal(
        await card.getByRole("list", { name: "Browser tools agents get" }).count(),
        0,
        `${label}: tools go`,
      );
      await toggle.click();
      await card.getByText("Browsing history").waitFor();
      await card.getByRole("button", { name: "Open browsing history" }).click();
      await page.getByTestId("browser-history").waitFor();
      await page.keyboard.press("Escape");
      await card.getByRole("button", { name: "Clear browsing data" }).click();
      const dialog = page.getByRole("dialog", { name: "Clear browsing data" });
      await dialog.getByRole("button", { name: "Clear data" }).click();
      await card.getByText("Cleared.", { exact: false }).waitFor();
      assert.deepEqual(errors, [], `${label}: no page errors in Settings`);
    } finally {
      await context.close();
    }
  }
  const plain = await browser.newPage({
    viewport: { width: 960, height: 640 },
    reducedMotion: "reduce",
  });
  patience(plain);
  try {
    await plain.goto(`${url}/?preview=browser&textOnly`);
    const annotate = plain.getByTestId("browser-annotate");
    await annotate.waitFor();
    const label = annotate.locator(".browser-annotate-label");
    assert.equal(await label.textContent(), "Annotate");
    assert.ok((await label.boundingBox()).width > 1);
    await annotate.click();
    await until(() => frameShown(plain), "The page is ready to pick");
    await plain.evaluate(() => window.browserFixture.pick(".hero .cta"));
    const note = plain.getByTestId("browser-note");
    await note.getByText(/cannot see images/).waitFor();
    await note.getByRole("button", { name: "Add to chat" }).click();
    const card = plain.locator(".chat-composer .annotation-card");
    await card.waitFor();
    await plain.getByTestId("browser-panel").waitFor({ state: "detached" });
    assert.equal(await card.locator("img").count(), 0);
    await card.getByRole("button", { name: /Add note/ }).click();
    const editor = plain.getByRole("textbox", { name: "Annotation note" });
    await editor.fill("Change the button text");
    await editor.press("Control+Enter");
    await editor.waitFor({ state: "detached" });
    assert.equal(await card.locator(".annotation-note").textContent(), "Change the button text");
    const input = plain.getByTestId("composer-input");
    assert.equal(await input.inputValue(), "");
    await input.fill("Try a shorter label");
    await input.press("Enter");
    await plain.locator(".chat-user-wrap .annotation-card").waitFor();
    const sent = await plain.evaluate(() => window.browserFixture.sent.at(-1));
    assert.equal(sent.text, "Try a shorter label");
    assert.equal(sent.annotations[0].image, null);
    assert.equal(sent.annotations[0].note, "Change the button text");
    assert.doesNotMatch(sent.annotations[0].details, /attached image/);
  } finally {
    await plain.close();
  }
  await checkBrowserMedia(browser, url, out, engine);
}

/**
 * Linux without GStreamer's plugins (`?media=off`): the panel says once, calmly, why pages play no
 * sound or video, and not again on this device. A page that stopped working twice says it reloads
 * without them.
 */
export async function checkBrowserMedia(browser, url, out, engine) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    patience(page);
    const errors = [];
    uncaught(page, errors);
    await page.goto(`${url}/?preview=browser&media=off`);
    const notice = page.getByTestId("browser-media-notice");
    await notice.waitFor();
    assert.match(
      await notice.textContent(),
      /^Audio and video are off here: GStreamer's base and good plugins are missing\. Install gst-plugins-base and gst-plugins-good, then restart Ghost\.$/,
      `${engine}: the notice names the packages`,
    );
    assert.equal(await notice.getAttribute("role"), "status", `${engine}: calm, not an alert`);
    await axe(page, `${engine} media notice`);
    await page.screenshot({ path: resolve(out, `${engine}-media-notice.png`) });
    await notice.getByRole("button", { name: "Dismiss" }).click();
    await notice.waitFor({ state: "detached" });
    await page.reload();
    await page.getByTestId("browser-panel").waitFor();
    await until(() => frameShown(page), `${engine}: the page shows again`);
    assert.equal(await notice.count(), 0, `${engine}: said once on this device`);

    // A page whose process ended: Reload, and when it ended twice, that media goes off.
    const crash = async (media) => {
      const chat = await page.evaluate(() => {
        const frame = document.querySelector("iframe[data-fixture-page]");
        return frame?.dataset.fixturePage ?? null;
      });
      await page.evaluate(
        ({ tabId, media }) =>
          window.browserFixture.emit({
            type: "chat",
            browser: {
              chat_id: "browser-chat",
              active: tabId,
              tabs: [
                {
                  id: tabId,
                  url: "http://localhost:3104/",
                  title: "Acme dev",
                  loading: false,
                  can_go_back: false,
                  can_go_forward: false,
                  crashed: true,
                  error: null,
                  zoom: 1,
                  asleep: true,
                  annotating: false,
                  media,
                },
              ],
            },
          }),
        { tabId: chat, media },
      );
      const card = page.getByRole("alert").filter({ hasText: "This page stopped working" });
      await card.waitFor();
      return card;
    };
    const twice = await crash(false);
    // This system has no media at all: the panel's own line said why, the card adds nothing.
    assert.equal(await twice.getByText("It stopped twice", { exact: false }).count(), 0);
    assert.deepEqual(errors, [], `${engine}: no page errors with media off`);
  } finally {
    await context.close();
  }

  const playing = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await playing.newPage();
    patience(page);
    await page.goto(`${url}/?preview=browser`);
    await page.getByTestId("browser-panel").waitFor();
    await until(() => frameShown(page), `${engine}: the page shows`);
    assert.equal(await page.getByTestId("browser-media-notice").count(), 0, `${engine}: no notice`);
    const tabId = await page.evaluate(
      () => document.querySelector("iframe[data-fixture-page]")?.dataset.fixturePage,
    );
    for (const media of [true, false]) {
      await page.evaluate(
        ({ tabId, media }) =>
          window.browserFixture.emit({
            type: "chat",
            browser: {
              chat_id: "browser-chat",
              active: tabId,
              tabs: [
                {
                  id: tabId,
                  url: "http://localhost:3104/",
                  title: "Acme dev",
                  loading: false,
                  can_go_back: false,
                  can_go_forward: false,
                  crashed: true,
                  error: null,
                  zoom: 1,
                  asleep: true,
                  annotating: false,
                  media,
                },
              ],
            },
          }),
        { tabId, media },
      );
      const card = page.getByRole("alert").filter({ hasText: "This page stopped working" });
      await card.waitFor();
      const second = card.getByText(
        "It stopped twice in a short time, so it reloads with audio and video off.",
      );
      if (media) assert.equal(await second.count(), 0, `${engine}: one end says nothing more`);
      else await second.waitFor();
      await card.getByRole("button", { name: "Reload" }).waitFor();
    }
    await axe(page, `${engine} crashed page`);
    await page.screenshot({ path: resolve(out, `${engine}-crashed-twice.png`) });
  } finally {
    await playing.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { checkEngines } = await import("./engines.mjs");
  const out = fileURLToPath(new URL("../../../target/browser-panel/", import.meta.url));
  await mkdir(out, { recursive: true });
  for (const [engine, browserType] of checkEngines()) {
    const browser = await browserType.launch();
    try {
      await checkBrowser(browser, await previewUrl(), out, engine);
      console.log(
        `${engine}: the browser panel, its notices, Annotate's note, history and Universal plugins passed in both appearances`,
      );
    } finally {
      await browser.close();
    }
  }
}
