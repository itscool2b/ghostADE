/**
 * Add, review and run a project check, then open the run for one turn. The commands below all
 * answer in memory. The actions in the page must never start an agent, shell or repository job.
 */
import assert from "node:assert/strict";
import AxeBuilder, { settled } from "./audit.mjs";
import { choose } from "./choose.mjs";
import { checkEngines } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const url = process.argv[2] ?? (await previewUrl());
function checksFixture() {
  const page = { tab_id: "tab", origin: "http://localhost:3100", on: false };
  const project = {
    project_id: "fixture",
    checks: [],
    suggestions: [],
    run: null,
    max_checks: 6,
    send_back: 0,
    max_send_back: 5,
    limit_minutes: 10,
    max_limit_minutes: 240,
  };
  const run = (id, state) => ({
    id,
    project_id: "fixture",
    chat_id: "preview",
    turn_id: "files",
    cause: "turn",
    state,
    reason: null,
    note: null,
    changed: null,
    results: [
      {
        check_id: "one",
        name: "Tests",
        command: "pnpm test",
        limit_minutes: 10,
        state,
        exit_code: state === "failed" ? 1 : 0,
        terminal_id: null,
        started_at: 1000,
        ended_at: 15000,
      },
    ],
    tries: 0,
    most: 1,
    needs: state === "failed",
    sent: false,
    picture: null,
    started_at: 1000,
    ended_at: 15000,
  });
  const changed = {
    ...run("review", "stopped"),
    chat_id: null,
    turn_id: null,
    cause: "person",
    reason: "command",
    results: [],
    changed: {
      parts: [{ what: "package.json, script test", was: "node old.mjs", now: "node new.mjs" }],
      more: 0,
    },
  };
  // Two runs for the same turn, then one requested manually without a turn.
  const history = [
    run("earlier", "failed"),
    { ...run("current", "passed"), picture: { width: 240, height: 136 } },
    { ...run("latest", "failed"), turn_id: null, cause: "person" },
  ];
  window.checkCalls = [];
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => 1,
    unregisterCallback() {},
    async invoke(name, args) {
      window.checkCalls.push({ name, args });
      switch (name) {
        case "checks_camera":
          if (args.on !== null) {
            if (args.tabId !== page.tab_id || args.origin !== page.origin)
              throw new Error("The page that was offered has changed.");
            page.on = args.on;
          }
          return structuredClone(page);
        case "checks_picture": {
          const canvas = document.createElement("canvas");
          canvas.width = 240;
          canvas.height = 136;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "#000000";
          ctx.fillText("Local project page", 16, 36);
          return canvas.toDataURL("image/jpeg");
        }
        case "checks_standing":
          return [];
        case "saved_prompts":
          return [];
        case "extension_list":
          return { on: false, extensions: [] };
        case "project_checks":
          return structuredClone(project);
        case "save_check": {
          const id = args.input.id ?? String(project.checks.length + 1);
          project.checks = [
            ...project.checks.filter((c) => c.id !== id),
            { ...args.input, id, last: null },
          ];
          return structuredClone(project);
        }
        case "remove_check":
          project.checks = project.checks.filter((c) => c.id !== args.id);
          return structuredClone(project);
        case "order_checks":
          project.checks = args.ids.map((id) => project.checks.find((c) => c.id === id));
          return structuredClone(project);
        case "set_checks_rule":
          project.send_back = args.sendBack;
          return structuredClone(project);
        case "run_project_checks":
          project.run =
            args.again === "review"
              ? { ...run("test", "running"), chat_id: null, turn_id: null }
              : changed;
          return structuredClone(project.run);
        case "stop_checks":
          project.run = {
            ...run("test", "stopped"),
            chat_id: null,
            turn_id: null,
            reason: "person",
          };
          return null;
        case "checks_output":
          return [`Output for ${args.runId}`];
        case "chat_checks":
          return structuredClone(history);
        case "fix_checks":
          history.at(-1).sent = true;
          return structuredClone(history.at(-1));
        case "chats_until_green":
          return [];
        case "keep_until_green":
          return args.on
            ? {
                repository: "team/site",
                number: 2,
                branch: "fix",
                tries: 0,
                most: 3,
                state: "watching",
                says: "Watching this branch.",
              }
            : null;
        default:
          return null;
      }
    },
  };
}

for (const [engine, launcher] of checkEngines()) {
  const browser = await launcher.launch({ headless: true });
  try {
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width: 960, height: 640 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      patience(page, 18000);
      const errors = [];
      uncaught(page, errors);
      await page.addInitScript(checksFixture);
      const shot = async (step) => {
        if (!process.env.GHOST_CHECK_SHOTS) return;
        await settled(page);
        for (const [width, height] of [
          [960, 640],
          [3840, 2160],
        ]) {
          await page.setViewportSize({ width, height });
          await settled(page);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.screenshot({
            path: `${process.env.GHOST_CHECK_SHOTS}/${engine}-${theme}-${width}-${step}.png`,
          });
        }
        await page.setViewportSize({ width: 960, height: 640 });
      };
      const button = (name, where = page) => where.getByRole("button", { name, exact: true });
      const toggle = (name) => page.getByRole("switch", { name, exact: true });
      const dialog = page.getByRole("dialog").last();
      const calls = (name) =>
        page.evaluate(
          (want) => window.checkCalls.filter((c) => c.name === want).map((c) => c.args),
          name,
        );
      const menu = async (name, action) => {
        await button(`Options for ${name}`).click();
        await page.getByRole("menuitem", { name: action, exact: true }).click();
      };
      const add = async (name, cmd, automatic) => {
        await page.getByTestId("new-project-check").click();
        const form = page.getByRole("dialog", { name: "Add check", exact: true });
        await form.getByLabel("Name", { exact: true }).fill(name);
        assert.ok(await button("Save check", form).isDisabled());
        await form.getByLabel("Command", { exact: true }).fill(cmd);
        const after = toggle("Run after changes");
        assert.equal(await after.isChecked(), false);
        if (automatic) {
          await after.click();
          await shot("form");
        }
        await button("Save check", form).click();
        await button(`Options for ${name}`).waitFor();
      };
      await page.goto(`${url}/?preview=project&tab=settings&theme=${theme}`);
      await add("Tests", "pnpm test", true);
      await add("Lint", "pnpm lint", false);
      assert.deepEqual(
        (await calls("save_check")).map((c) => c.input.automatic),
        [true, false],
      );
      await menu("Lint", "Move up");
      await page.waitForFunction(() => window.checkCalls.some((c) => c.name === "order_checks"));
      assert.deepEqual((await calls("order_checks"))[0].ids, ["2", "1"]);
      await choose(page.getByLabel("Send failures back", { exact: true }), "2");
      await page.waitForFunction(() => window.checkCalls.some((c) => c.name === "set_checks_rule"));
      assert.equal((await calls("set_checks_rule"))[0].sendBack, 2);
      assert.equal((await calls("run_project_checks")).length, 0);
      await page.locator('[data-setting="Run all checks"]').getByRole("button").click();
      await page.getByText(/Before · node old.mjs/).waitFor();
      await page.getByText(/Now · node new.mjs/).waitFor();
      assert.equal((await calls("run_project_checks")).length, 1);
      await shot("review");
      await button("Allow and run").click();
      await button("Stop").click();
      await page.getByRole("heading", { name: "Stopped", exact: true }).waitFor();
      assert.equal((await calls("run_project_checks"))[1].again, "review");
      assert.equal((await calls("stop_checks"))[0].runId, "test");
      await menu("Lint", "Remove");
      await button("Cancel", dialog).click();
      assert.equal((await calls("remove_check")).length, 0);
      await menu("Lint", "Remove");
      await button("Remove", dialog).click();
      await button("Options for Lint").waitFor({ state: "detached" });

      // The matching Settings row opens that project's own list without running anything.
      await page.goto(`${url}/?preview=settings&page=chats&theme=${theme}`);
      await page.getByTestId("settings-project-checks").click();
      await page.getByRole("option").first().click();
      await page.getByTestId("new-project-check").waitFor();
      await shot("settings");
      assert.equal((await calls("run_project_checks")).length, 0);
      await page.keyboard.press("Escape");

      // A turn has one result, attributed to its latest run. Opening history does not mark
      // another run seen or present permission to repeat an out-of-date command.
      await page.goto(`${url}/?preview=file-links&theme=${theme}`);
      await page.getByTestId("changed-files").last().waitFor();
      const receipt = page.getByTestId("turn-checks");
      await receipt.waitFor();
      assert.equal(await receipt.count(), 1);
      assert.match(await receipt.textContent(), /Checks passed.*14 s/);
      await button("View page after checks").waitFor();
      await shot("turn");
      await button("View page after checks").click();
      await dialog.getByRole("img", { name: "Project page after checks" }).waitFor();
      await button("Zoom in", dialog).click();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog", { name: "Page after checks" }).waitFor({ state: "detached" });
      assert.equal((await calls("checks_picture"))[0].runId, "current");
      await receipt.click();
      await button("Show", dialog).click();
      await dialog.getByText("Output for current", { exact: true }).waitFor();
      assert.equal((await calls("checks_seen")).length, 0);
      assert.equal(await button("Run again", dialog).count(), 0);
      await shot("history");
      await button("Latest checks", dialog).click();
      await button("Ask to fix", dialog).waitFor();
      await page.waitForFunction(() => window.checkCalls.some((c) => c.name === "checks_seen"));
      await settled(page);
      assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
      await button("Ask to fix", dialog).click();
      await dialog.getByText("Sent back to the agent.", { exact: true }).waitFor();
      assert.equal((await calls("fix_checks"))[0].runId, "latest");
      const picture = toggle("Save pictures after checks");
      await picture.waitFor();
      assert.equal(await picture.isChecked(), false);
      await picture.click();
      await page.waitForFunction(() =>
        window.checkCalls.some((c) => c.name === "checks_camera" && c.args.on === true),
      );
      await page
        .locator('[data-setting="Save pictures after checks"] [role="switch"]:checked')
        .waitFor();
      assert.equal(
        (await calls("checks_camera")).find((c) => c.on === true).origin,
        "http://localhost:3100",
      );
      await shot("pictures");
      await picture.click();
      await page.waitForFunction(() =>
        window.checkCalls.some((c) => c.name === "checks_camera" && c.args.on === false),
      );
      const watch = toggle("Keep working until checks pass");
      assert.equal(await watch.isChecked(), false);
      await watch.click();
      await dialog.getByText("Watching this branch.", { exact: true }).waitFor();
      await watch.click();
      await dialog
        .getByText("Watching this branch.", { exact: true })
        .waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      assert.equal((await calls("run_chat_checks")).length, 0);
      assert.deepEqual(errors, []);
      console.log(engine, theme, "checks, review, stop, per-turn history and follow-up passed");
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
