/** Explicit installer review and cancellation using the production terminal and synthetic IPC. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { chromium, webkit } from "playwright";
import { insideWell } from "./edges.mjs";
import { patience } from "./patience.mjs";
import { uncaught } from "./uncaught.mjs";
import { whole } from "./whole.mjs";

// Dialogs fade in and controls settle their colours; audit only once every finite animation ends.
const settled = (page) =>
  page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  );

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/setup-actions-browser");
const url = "http://127.0.0.1:1467/setup-actions.html";
const require = createRequire(import.meta.url);
const vite = resolve(dirname(require.resolve("vite/package.json")), "bin/vite.js");
const server = spawn(
  process.execPath,
  [vite, "--host", "127.0.0.1", "--port", "1467", "--strictPort"],
  { cwd: app, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
);
let output = "";
for (const stream of [server.stdout, server.stderr])
  stream.on("data", (data) => {
    output = (output + data).slice(-8192);
  });
try {
  await mkdir(out, { recursive: true });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(output);
    try {
      ready = (await fetch(url)).ok;
    } catch {
      /* Owned fixture server starting. */
    }
    if (ready) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(ready, output);
  for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
    const browser = await launcher.launch({ headless: true });
    try {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1100 },
        reducedMotion: "reduce",
      });
      await context.route("**/*", (route) =>
        new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
      );
      const page = await context.newPage();
      patience(page);
      const errors = [];
      uncaught(page, errors);
      await page.goto(url);
      const calls = () => page.evaluate(() => window.setupActionsFixture.calls());
      assert.deepEqual(await calls(), []);
      await page.getByRole("button", { name: "Review installation" }).click();
      const start = page.getByRole("button", { name: "Start installation" });
      await start.waitFor();
      await page.waitForFunction(
        () => !document.querySelector(".terminal-sheet__button--primary")?.disabled,
      );
      assert.deepEqual(
        await calls(),
        ["review"],
        "Opening review cannot reserve or start a process",
      );
      assert.equal(await page.evaluate(() => window.injected), undefined);
      // The sheet's buttons settle their colours once the terminal is ready; audit that state.
      await page.waitForFunction(() =>
        document.getAnimations().every((animation) => !(animation instanceof CSSTransition)),
      );
      assert.deepEqual(
        (await new AxeBuilder({ page }).analyze()).violations,
        [],
        `${engine} review accessibility`,
      );
      await page.screenshot({ path: resolve(out, `${engine}-install-review.png`) });
      await page.getByRole("button", { name: "Close installation terminal" }).click();
      assert.deepEqual(await calls(), ["review", "refresh"]);
      await page.getByRole("button", { name: "Review installation" }).click();
      await page.getByRole("button", { name: "Start installation" }).click();
      await page.waitForFunction(() => window.setupActionsFixture.calls().includes("start"));
      await page.getByRole("button", { name: "Close installation terminal" }).click();
      await page.waitForFunction(() => window.setupActionsFixture.calls().includes("close"));
      assert.equal((await calls()).filter((call) => call === "start").length, 1);
      await page.goto(`${url}?stale`);
      await page.getByRole("button", { name: "Review installation" }).click();
      await page.getByRole("button", { name: "Start installation" }).click();
      await page
        .getByText("The installer changed. Review the installation again.", { exact: true })
        .waitFor();
      assert.deepEqual(await calls(), ["review", "reserve", "start", "close"]);
      // After the installer ends the sheet says what detection found, not npm's exit code, and
      // its filled answer closes it or tries again. npm exiting cleanly while the agent still read
      // "Not installed" was the setup failure of December 2026.
      const finish = async (ends) => {
        await page.goto(`${url}?ends=${ends}`);
        await page.getByRole("button", { name: "Review installation" }).click();
        await page.getByRole("button", { name: "Start installation" }).click();
        await page.locator(".terminal-sheet[data-outcome]").waitFor();
        await settled(page);
        return page.locator(".terminal-sheet");
      };
      let sheet = await finish("ready");
      assert.equal(await sheet.getAttribute("data-outcome"), "passed");
      await page.getByText("Pi 1.0.2 is ready. Sign in is next.", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "Start installation" }).count(), 0);
      const done = page.getByRole("button", { name: "Done", exact: true });
      // The answer takes the keyboard in an effect once the sheet settles: a loaded WebKit can be
      // a frame behind the words, so wait for the focus (up to 5 s) before holding it to it.
      await done.evaluate(
        (button) =>
          new Promise((resolve) => {
            if (button === document.activeElement) return resolve();
            button.addEventListener("focus", () => resolve(), { once: true });
            setTimeout(resolve, 5000);
          }),
      );
      assert.equal(await done.evaluate((button) => button === document.activeElement), true);
      assert.deepEqual(
        (await new AxeBuilder({ page }).analyze()).violations,
        [],
        `${engine} finished installation accessibility`,
      );
      await page.screenshot({ path: resolve(out, `${engine}-install-ready.png`) });
      await done.click();
      await sheet.waitFor({ state: "detached" });
      // The check already detected the agents: closing does not detect a second time.
      assert.equal((await calls()).filter((call) => call === "refresh").length, 1);
      sheet = await finish("undetected");
      assert.equal(await sheet.getAttribute("data-outcome"), "failed");
      await page
        .getByText(
          "The installer finished, but Ghost cannot start Pi: The shell shim has no supported package bin.",
          { exact: true },
        )
        .waitFor();
      await page.screenshot({ path: resolve(out, `${engine}-install-undetected.png`) });
      sheet = await finish("unchecked");
      assert.equal(await sheet.getAttribute("data-outcome"), "failed");
      await page
        .getByText("The installer finished, but Ghost could not check for Pi just now.", {
          exact: false,
        })
        .waitFor();
      sheet = await finish("failed");
      assert.equal(await sheet.getAttribute("data-outcome"), "failed");
      await page
        .getByText("The installation stopped with code 243. Its last lines below say why.", {
          exact: true,
        })
        .waitFor();
      await page.getByRole("button", { name: "Close", exact: true }).waitFor();
      await page.screenshot({ path: resolve(out, `${engine}-install-failed.png`) });
      // Try again is a new review and a new terminal, in the same place.
      const reviews = (await calls()).filter((call) => call === "review").length;
      await page.getByRole("button", { name: "Try again", exact: true }).click();
      await page.getByRole("button", { name: "Start installation" }).waitFor();
      assert.equal((await calls()).filter((call) => call === "review").length, reviews + 1);
      assert.equal(await page.locator(".terminal-sheet").getAttribute("data-state"), "idle");
      // Clone: the form shows Rust's exact command before anything runs; Clone starts it, Cancel
      // stops it and removes the unfinished folder, and a failure keeps Git's own last lines.
      const command =
        "git clone --progress -- https://github.com/auracode/orbit C:\\Users\\fixture\\code\\orbit";
      const cloneForm = async (query = "") => {
        await page.goto(`${url}${query}`);
        assert.deepEqual(await calls(), []);
        await page.getByRole("button", { name: "Clone a repository", exact: true }).click();
        assert.deepEqual(await calls(), [], "Opening clone never starts native work");
        await page
          .getByRole("textbox", { name: "Repository" })
          .fill("https://github.com/auracode/orbit");
        await page.getByRole("button", { name: "Choose a folder" }).click();
      };
      const started = async () => (await calls()).filter((call) => call === "clone-start").length;
      await cloneForm();
      await page.getByText(command, { exact: true }).waitFor();
      assert.equal(await started(), 0, "Showing the command runs nothing");
      assert.equal(await page.getByRole("textbox", { name: "Folder name" }).inputValue(), "orbit");
      await settled(page);
      assert.deepEqual(
        (await new AxeBuilder({ page }).analyze()).violations,
        [],
        `${engine} clone form accessibility`,
      );
      await page.screenshot({ path: resolve(out, `${engine}-clone-form.png`) });
      // A refused address says why under its field, and Clone waits.
      await page.getByRole("textbox", { name: "Repository" }).fill("http://github.com/o/r");
      await page
        .getByText("Plain http:// sends the repository unencrypted.", { exact: false })
        .waitFor();
      assert.equal(
        await page.getByRole("textbox", { name: "Repository" }).getAttribute("aria-invalid"),
        "true",
      );
      assert.equal(
        await page.getByRole("button", { name: "Clone", exact: true }).isDisabled(),
        true,
      );
      await page.getByRole("button", { name: "Close clone", exact: true }).click();
      assert.equal(await started(), 0);
      assert.ok((await calls()).includes("clone-cancel-review"), "Closing releases the review");
      // Start, then cancel.
      await cloneForm();
      await page.getByText(command, { exact: true }).waitFor();
      await page.getByRole("button", { name: "Clone", exact: true }).click();
      await page.getByRole("progressbar", { name: "Clone progress" }).waitFor();
      await page.getByText("7.36 MiB received").waitFor();
      await settled(page);
      assert.deepEqual(
        (await new AxeBuilder({ page }).analyze()).violations,
        [],
        `${engine} cloning accessibility`,
      );
      await page.screenshot({ path: resolve(out, `${engine}-cloning.png`) });
      await page.getByRole("button", { name: "Cancel clone" }).click();
      await page
        .getByText("Clone canceled. The unfinished folder was removed.", { exact: true })
        .waitFor();
      assert.equal(await started(), 1);
      // A finished clone hands its folder over once.
      await cloneForm("?ready");
      await page.getByRole("button", { name: "Clone", exact: true }).click();
      await page.waitForFunction(() =>
        window.setupActionsFixture.calls().includes("clone-use-folder"),
      );
      // The dialog closes with the folder.
      await page.waitForFunction(() => document.querySelector("dialog") === null);
      // A failure keeps Git's lines; Try again starts a fresh review.
      await cloneForm("?error");
      await page.getByRole("button", { name: "Clone", exact: true }).click();
      await page
        .getByRole("alert")
        .filter({ hasText: "Git could not find this repository" })
        .waitFor();
      await page.getByText("remote: Repository not found.", { exact: false }).waitFor();
      await settled(page);
      assert.deepEqual(
        (await new AxeBuilder({ page }).analyze()).violations,
        [],
        `${engine} clone failure accessibility`,
      );
      await page.screenshot({ path: resolve(out, `${engine}-clone-error.png`) });
      await page.getByRole("button", { name: "Try again" }).click();
      await page.waitForFunction(
        () =>
          window.setupActionsFixture.calls().filter((call) => call === "clone-start").length === 2,
      );
      // A taken folder name is refused beside the name, before anything runs.
      await cloneForm("?existing");
      await page.getByText("already has a orbit folder", { exact: false }).waitFor();
      assert.equal(
        await page.getByRole("button", { name: "Clone", exact: true }).isDisabled(),
        true,
      );
      assert.equal(await started(), 0);
      assert.deepEqual(errors, []);
      // In the smallest window the sheet is what scrolls, and nothing in it does: the review stands at
      // its own height with all it says, a wheel and the keys reach the rest, and Start, always in
      // view, brings the terminal with it.
      await page.setViewportSize({ width: 960, height: 640 });
      await page.goto(url);
      await page.getByRole("button", { name: "Review installation" }).click();
      await start.waitFor();
      await page.waitForFunction(
        () => !document.querySelector(".terminal-sheet__button--primary")?.disabled,
      );
      const well = page.locator(".terminal-sheet__viewport");
      const body = page.locator(".terminal-sheet > .g-dialog-body");
      const at = () => body.evaluate((node) => Math.round(node.scrollTop));
      const inside = await page.locator(".setup-install-review").evaluate((review) => {
        const own = [review, ...review.querySelectorAll("*")];
        return own.filter(
          (part) => part.scrollHeight > part.clientHeight + 1 && part.clientHeight > 0,
        ).length;
      });
      assert.equal(inside, 0, `${engine}: nothing in the review scrolls by itself`);
      await whole(start);
      for (const notice of await page.locator(".setup-install-review > ul li").all())
        await whole(notice);
      await page.mouse.move(480, 300);
      await page.mouse.wheel(0, 2000);
      await whole(well);
      await page.mouse.wheel(0, -2000);
      await page.waitForFunction(
        () => document.querySelector(".terminal-sheet > .g-dialog-body").scrollTop === 0,
      );
      await start.focus();
      await page.keyboard.press("End");
      await whole(well);
      await page.keyboard.press("Home");
      await page.waitForFunction(
        () => document.querySelector(".terminal-sheet > .g-dialog-body").scrollTop === 0,
      );
      // Up to WebKit 18 a flex box counts its padding again after a part that reaches over it: the
      // sheet had a bar at its foot on macOS 15 and could be pushed aside. No engine here does, so
      // what is asked is that nothing in such a body reaches over its padding.
      const reaches = await body.evaluate((node) =>
        [...node.children]
          .filter((part) => Number.parseFloat(getComputedStyle(part).marginRight) < 0)
          .map((part) => part.localName),
      );
      assert.deepEqual(reaches, [], `${engine}: nothing reaches over the sheet's padding`);
      const room = await body.evaluate((node) => {
        const foot = node.querySelector("footer").getBoundingClientRect();
        return node.getBoundingClientRect().left + node.clientWidth - foot.right;
      });
      assert.ok(Math.abs(room) < 1, `${engine}: the foot ends ${room}px from the sheet's edge`);
      await start.click();
      await page.waitForFunction(() => window.setupActionsFixture.calls().includes("start"));
      await whole(well);
      await insideWell(page, ".terminal-sheet__viewport", engine);
      assert.ok((await at()) > 0);
      await page.screenshot({ path: resolve(out, `${engine}-install-low.png`) });
      // What detection finds is read as it is drawn, however late it answers, and a sheet or a
      // setup that has gone meanwhile asks for nothing more.
      for (const late of ["", "&late=300"]) {
        await finish(`ready${late}`);
        assert.equal(await sheet.getAttribute("data-outcome"), "passed", `${engine}${late}`);
      }
      for (const leaves of ["Close installation terminal", "Leave setup"]) {
        await page.goto(`${url}?ends=ready&late=300`);
        await page.getByRole("button", { name: "Review installation" }).click();
        await page.getByRole("button", { name: "Start installation" }).click();
        await page.waitForFunction(() => window.setupActionsFixture.calls().includes("refresh"));
        await page
          .getByRole("button", { name: leaves, includeHidden: true })
          .evaluate((button) => button.click());
        await page.locator(".terminal-sheet").waitFor({ state: "detached" });
        await page.waitForTimeout(500);
        assert.equal(await page.locator(".terminal-sheet").count(), 0);
      }
      await page.setViewportSize({ width: 1440, height: 1100 });
      // In the app the installation itself takes the button away that holds its sheet: once the agent
      // is found, Sign in stands there, in its row and in a chat's agent menu. The sheet stays until
      // it is closed and says how it went, and the keyboard is back where the installation began.
      const begin = page.getByRole("button", { name: "Start installation" });
      const said = async () => {
        await page.locator(".terminal-sheet[data-outcome]").waitFor();
        await page.waitForTimeout(300);
        return page.locator(".terminal-sheet__status").textContent();
      };
      const focus = (selector) =>
        page.waitForFunction(
          (at) => document.activeElement?.matches(at) && !document.querySelector(".terminal-sheet"),
          selector,
          { timeout: 5000 },
        );
      for (const [ends, verdict, leave] of [
        ["ready", "Grok Build 1.0.70 is ready. Sign in is next.", "Done"],
        [
          "broken",
          "The installer finished, but Ghost cannot start Grok Build: The shell shim has no supported package bin.",
          "Close",
        ],
      ]) {
        await page.goto(`${new URL("/", url)}?preview=agents&ends=${ends}&late`);
        await page.locator('.agent-row-toggle[aria-label^="Grok Build"]').click();
        await page.getByRole("button", { name: "Install Grok Build" }).click();
        await begin.click();
        assert.equal(await said(), verdict, `${engine}: on the Agents page, ${ends}`);
        await page.getByRole("button", { name: leave, exact: true }).click();
        await focus('.agent-row-toggle[aria-label^="Grok Build"]');
      }
      const pill = page.locator(".chat-composer .chat-agent-pill");
      for (const way of ["Done", "Escape"]) {
        await page.goto(
          `${new URL("/", url)}?preview=settled&agents=lineup&agent=missing&ends=ready`,
        );
        await pill.locator("summary").click();
        await pill.getByRole("button", { name: "Install Claude Code" }).click();
        await begin.waitFor();
        if (way === "Done") {
          await begin.click();
          assert.equal(
            await said(),
            "Claude Code 2.1.310 is ready. Sign in is next.",
            `${engine}: from a chat's agent menu`,
          );
          await page.getByRole("button", { name: way, exact: true }).click();
        } else await page.keyboard.press(way);
        await focus(".chat-composer .chat-agent-pill > summary");
        assert.equal(
          await pill.evaluate((menu) => menu.open),
          false,
          `${engine}: the menu is done`,
        );
      }
      // Recovery is record-only: no clone starts, reuse revalidates, retry needs a new folder.
      await page.goto(`${url}?recovery`);
      await page.getByRole("button", { name: "Clone a repository", exact: true }).click();
      await page.getByRole("region", { name: "Interrupted clones" }).waitFor();
      await settled(page);
      assert.equal(
        await page.locator("dialog").evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth),
        true,
        `${engine} recovery actions fit the dialog`,
      );
      assert.deepEqual(
        (await new AxeBuilder({ page }).analyze()).violations,
        [],
        `${engine} clone recovery accessibility`,
      );
      await page.screenshot({ path: resolve(out, `${engine}-clone-recovery.png`) });
      await page.getByRole("button", { name: "Open folder", exact: true }).click();
      await page.waitForFunction(() =>
        window.setupActionsFixture.calls().includes("clone-recovery-open"),
      );
      await page.getByRole("button", { name: "Retry in another folder" }).click();
      await page.getByRole("button", { name: "Choose a folder", exact: true }).waitFor();
      assert.equal(
        await page.getByRole("button", { name: "Clone", exact: true }).isDisabled(),
        true,
      );
      assert.equal(await started(), 0);
      await page.getByRole("button", { name: "Dismiss notice" }).click();
      await page.getByRole("region", { name: "Interrupted clones" }).waitFor({ state: "detached" });
      assert.ok((await calls()).includes("clone-recovery-dismiss"));
      assert.equal(await started(), 0);
      assert.ok(!(await calls()).includes("clone-cancel"));
      await page.goto(`${url}?recovery`);
      await page.getByRole("button", { name: "Clone a repository", exact: true }).click();
      await page.getByRole("button", { name: "Add existing project" }).click();
      await page.waitForFunction(() =>
        window.setupActionsFixture.calls().includes("clone-use-folder"),
      );
      assert.ok((await calls()).includes("clone-recovery-validate"));
      assert.equal(await started(), 0);
      assert.deepEqual(errors, []);
      console.log(
        `${engine}: install review/cancel, its verdict where the agent is listed and in a chat, clone command before start, refused address, cancel, finish, failure, retry, taken name, interrupted clone actions and accessibility passed`,
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  server.kill();
}
