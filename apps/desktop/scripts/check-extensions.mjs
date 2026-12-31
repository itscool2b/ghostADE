/** The installed page and its review, with the native commands replaced by an empty profile. */
import assert from "node:assert/strict";
import { checkEngines } from "./engines.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const url = process.argv[2] ?? (await previewUrl());
for (const [engine, launcher] of checkEngines()) {
  const browser = await launcher.launch({ headless: true });
  try {
    for (const colorScheme of ["light", "dark"]) {
      for (const [width, height] of [
        [960, 640],
        [1440, 900],
        [3840, 2160],
      ]) {
        const page = await browser.newPage({
          viewport: { width, height },
          colorScheme,
          reducedMotion: "reduce",
        });
        page.setDefaultTimeout(30000);
        const errors = [];
        uncaught(page, errors);
        await page.addInitScript(() => {
          const file = {
            id: "answer",
            name: "Last answer",
            version: "1.0.0",
            author: "Ghost",
            description: "Copy the last answer as Markdown.",
            rights: { read: true, chats: true },
            commands: [
              { id: "copy", title: "Copy answer", places: ["chat"], run: ["node", "copy.mjs"] },
            ],
            events: [],
          };
          const source = { address: "https://github.com/example/answer", kind: "github" };
          const state = { on: false, extensions: [] };
          window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
          window.__TAURI_INTERNALS__ = {
            metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
            transformCallback: () => 1,
            unregisterCallback() {},
            async invoke(cmd, args) {
              if (cmd === "extension_list") return structuredClone(state);
              if (cmd === "extensions_enabled") state.on = args.on;
              if (cmd === "extension_look")
                return { file, source, missing: [], token: "preview", files: [], change: null };
              if (cmd === "extension_add") {
                window.added = args.given;
                state.extensions = [
                  { file, source, given: args.given, on: true, running: false, missing: [] },
                ];
              }
              return null;
            },
          };
        });
        const name = (role, value) => page.getByRole(role, { name: value, exact: true });
        await page.goto(`${url}/?preview=settings&page=experiments&theme=${colorScheme}`);
        const toggle = name("switch", "Extensions");
        await toggle.click();
        await page.locator('[data-setting="Manage extensions"]').getByRole("button").click();
        await name("button", "Add an extension").click();
        await name("textbox", "GitHub repository").fill("https://github.com/example/answer");
        await name("button", "Review").click();
        await name("button", "Review permissions").waitFor();
        const shot = async (tag) => {
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          if (process.env.GHOST_EXTENSION_SHOTS)
            await page.screenshot({
              path: `${process.env.GHOST_EXTENSION_SHOTS}/${engine}-${width}-${colorScheme}-${tag}.png`,
            });
        };
        await shot("source");
        await name("button", "Review permissions").click();
        const read = name("switch", "Read chats, projects and usage");
        const work = name("switch", "Start, steer, queue and stop chats");
        assert.ok(await work.isDisabled());
        await read.click();
        await work.click();
        await read.click();
        assert.equal(await work.getAttribute("aria-checked"), "false");
        await read.click();
        await shot("rights");
        await name("button", "Choose projects").click();
        await name("switch", "All projects").click();
        await name("button", "Add and turn on").click();
        await name("button", "Options for Last answer").waitFor();
        const given = await page.evaluate(() => window.added);
        assert.deepEqual(given.projects, []);
        assert.equal(given.rights.read, true);
        assert.equal(given.rights.chats, false);
        await shot("installed");
        assert.deepEqual(errors, []);
        console.log(engine, width, colorScheme, "passed");
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}
