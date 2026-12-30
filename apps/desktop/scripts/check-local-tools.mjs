/**
 * Command-line access and disk space in Settings, over in-memory command responses.
 * This check never changes a real search path, runs a command or deletes files.
 */
import assert from "node:assert/strict";
import AxeBuilder, { settled } from "./audit.mjs";
import { checkEngines } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const url = process.argv[2] ?? (await previewUrl());
function localTools() {
  const command = {
    enabled: false,
    agents: false,
    paused: false,
    executable: "/Applications/Ghost ADE.app/Contents/MacOS/ghost",
    found: "/usr/local/bin/ghost",
    path_hint: 'export PATH="$HOME/.local/bin:$PATH"',
    isolated: false,
  };
  let stop;
  window.toolCalls = [];
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => 0,
    unregisterCallback: () => {},
    invoke: async (name, args) => {
      window.toolCalls.push(name);
      switch (name) {
        case "terminal_link":
          return { ...command };
        case "set_terminal_link":
          command.enabled = args.on;
          if (!command.enabled) command.agents = false;
          return { ...command };
        case "terminal_agents":
          command.agents = args.on;
          return { ...command };
        case "chats_fullness":
          return { bytes: 90000000, empty: 45000000, needed: 101000000, seconds: 12, worth: true };
        case "weigh_chats":
          return { written: 4500000, tools: 40000000 };
        case "shrink_chats":
          return new Promise((_, reject) => {
            stop = () => reject({ code: "internal", message: "Stopped. No data changed." });
          });
        case "stop_shrinking":
          stop();
          return null;
        case "clear_logs":
          return { bytes: 42000 };
        default:
          throw { code: "internal", message: `No ${name} here.` };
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
      patience(page, 15000);
      const errors = [];
      uncaught(page, errors);
      await page.goto(`${url}/?preview=settings&theme=system`);
      const sections = page.getByRole("navigation", { name: "Settings sections" });
      const button = (name) => page.getByRole("button", { name, exact: true });
      const toggle = (name) => page.getByRole("switch", { name, exact: true });
      const dialog = page.getByRole("dialog");
      await sections.waitFor();
      await page.evaluate(localTools);
      await sections.getByRole("button", { name: "Terminal", exact: true }).click();
      const command = toggle("Use ghost in a terminal");
      const agents = toggle("Agents in a chat may use it");
      await page.waitForFunction(
        () => document.querySelector('[data-testid="terminal-command"]')?.disabled === false,
      );
      assert.equal(await command.isChecked(), false);
      assert.equal(await agents.count(), 0);
      await command.click();
      await agents.waitFor();
      assert.equal(await agents.isChecked(), false);
      await button("Copy path").waitFor();
      await button("Copy line").waitFor();
      await page.getByText("Another command comes first", { exact: true }).waitFor();
      await agents.click();
      assert.equal(await agents.isChecked(), true);
      await settled(page);
      assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
      await command.click();
      await agents.waitFor({ state: "detached" });
      await command.click();
      await agents.waitFor();
      assert.equal(await agents.isChecked(), false);
      await sections.getByRole("button", { name: "Data & privacy", exact: true }).click();
      await button("Measure").click();
      await page.getByText(/of messages and .* of tool output/).waitFor();
      await button("Make room").click();
      await dialog.getByText(/12 seconds/).waitFor();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      assert.ok(!(await page.evaluate(() => window.toolCalls.includes("shrink_chats"))));
      await button("Make room").click();
      await dialog.getByRole("button", { name: "Make room", exact: true }).click();
      await dialog.getByRole("button", { name: "Stop", exact: true }).click();
      await page.getByText("Stopped. No data changed.", { exact: true }).waitFor();
      await button("Clear logs").click();
      assert.ok(!(await page.evaluate(() => window.toolCalls.includes("clear_logs"))));
      await dialog.getByRole("button", { name: "Clear logs", exact: true }).click();
      await page.getByText(/Cleared .* of logs/).waitFor();
      assert.deepEqual(errors, []);
      await context.close();
      console.log(
        engine,
        theme,
        "command-line permissions, collisions, confirmations and Stop passed",
      );
    }
  } finally {
    await browser.close();
  }
}
