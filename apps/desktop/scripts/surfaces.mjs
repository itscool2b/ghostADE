/**
 * Every surface of the app that a preview can show, for whatever goes through all of them: the
 * pictures (shots.mjs) and the check of what is painted (check-look.mjs). A part that is new gets
 * its line here, with the states it has: waiting, empty, refused, open, under the pointer.
 *
 * A surface has a `name`, which begins the way its neighbours' names do (`--only settings` takes all
 * of them), and its `query`, or for a page of its own its `page`. Then, where it needs them: `steps`
 * that bring it about, `tall` when there is more of it than a window shows, and `hover` when the
 * pointer is part of it and has to stay where the steps left it.
 */
import { settled } from "./audit.mjs";

const press = (name) => async (page) => {
  await page.getByRole("button", { name, exact: true }).first().click();
  await page.getByRole("dialog").first().waitFor();
};

const inDialog = (name) => (page) =>
  page.getByRole("dialog").last().getByRole("button", { name, exact: true }).click();

/** One step after another. */
const then =
  (...steps) =>
  async (page) => {
    for (const step of steps) await step(page);
  };

/** A tab of Remote access (Devices, Bots, Automations, Computers), by its name. */
const tab = (name) => (page) => page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();

/** A row that opens, by the name it wears. */
const open = (name) => (page) =>
  page.getByRole("button", { name, expanded: false }).first().click();

/** An agent of "More agents", its sheet open, and Add pressed in it where `then` waits for that. */
const offered = (name, ...steps) =>
  then(
    async (page) => {
      await page.getByRole("searchbox", { name: "Search agents" }).fill(name);
      await page.getByRole("button", { name: `Add ${name}`, exact: true }).click();
      await page.getByTestId("add-agent").waitFor();
    },
    ...steps,
  );
const appears = (testId) => (page) => page.getByTestId(testId).first().waitFor();

/** An agent the person added, opened in the list above. */
const addedAgent = (name) => async (page) => {
  await page.locator(".agent-row-toggle").filter({ hasText: name }).click();
  await page.getByTestId("added-agent").scrollIntoViewIfNeeded();
};

/** "Add your own" with a command in it, and Try pressed. */
const ownAgent = (command) =>
  then(press("Add your own"), async (page) => {
    await page.getByTestId("own-agent-command").fill(command);
    await page.getByTestId("own-agent-arguments").fill("--acp");
    await page.getByTestId("own-agent-try").click();
  });

/** A picker or menu of the chat, opened by the name its button wears (or the name's end). */
const picker = (name) => (page) =>
  page
    .locator(`summary[aria-label="${name}"], summary[aria-label$="${name}"]`)
    .locator("visible=true")
    .first()
    .click();

const modelMenu = (page) => page.locator('summary[aria-label*="Model and"]').first().click();

/** A key in the shape Anthropic gives them, put together here so no file holds one whole. */
const pastedKey = ["sk", "ant", "api03", "Q".repeat(44) + "w".repeat(44)].join("-");

/** The message box's "+" menu, its variable dialog, and a key pasted into the box. */
const composerMenu = picker("Add to message");
const composerDialog = then(composerMenu, async (page) => {
  await page.getByTestId("composer-variable").click();
  await page.getByTestId("variable-dialog").waitFor();
});
const composerKey = async (page) => {
  const box = page.getByTestId("composer-input");
  await box.focus();
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    document.activeElement?.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, pastedKey);
  await box.fill(`Use this key: ${pastedKey}`);
  await page.getByTestId("composer-secret").waitFor();
};

/** The sidebar's list of chats set aside, and the dialog that sets the open chat aside. */
const snoozedList = async (page) => {
  await page.getByTestId("chats-snoozed").click();
  await page.getByRole("button", { name: "Back to projects", exact: true }).waitFor();
};
const setAside = async (page) => {
  await picker("Chat details and controls")(page);
  await page.getByTestId("chat-set-aside-menu").click();
  await page.getByRole("dialog", { name: "Set aside" }).waitFor();
};

/** Onboarding, walked to the step whose heading starts with `heading`. */
const ONBOARDING = [
  ["Get started", /^Found 3 agents\./],
  ["Continue", /^Add a first project\./],
  ["Continue", /^Optional tools/],
];
const onboarding = (count, tool) => async (page) => {
  await page.getByRole("button", { name: "Get started" }).waitFor();
  for (const [button, heading] of ONBOARDING.slice(0, count)) {
    await page.getByRole("button", { name: button, exact: true }).click();
    await page.getByRole("heading", { name: heading }).waitFor();
  }
  if (tool) await page.getByRole("button", { name: tool }).click();
};

/** The microphone of the dictation fixture pressed, and then its controls: what it is to hear. */
const dictate =
  (...heard) =>
  async (page) => {
    await page.getByRole("button", { name: "Dictate a message", exact: true }).click();
    await page.getByTestId("dictation-bar").waitFor();
    // The fixture's controls act without taking the focus, as the engine does.
    for (const name of heard)
      await page.getByRole("button", { name, exact: true }).evaluate((node) => node.click());
  };

/** The fixture's GitHub has answered for the page of pull requests, or for its issues. */
const heard = (page) => page.getByTestId("pull-row").first().waitFor();
const heardIssues = (page) => page.getByTestId("issue-row").first().waitFor();

/** Other computers, one in each way a row can stand; then the dialog that adds one, with a link. */
const COMPUTERS =
  "studio:ready:2,attic:asleep,basement:away,shed:signed_out,loft:paused,office:elsewhere,old:removed,lab:version,barn:unreached,cabin:stopped";
const addComputer = (link, takes) => async (page) => {
  await tab("Computers")(page);
  await press("Add a computer")(page);
  if (!link) return;
  if (takes)
    await page.evaluate((ms) => {
      window.computersFixture.takes = ms;
    }, takes);
  const code = [link.repeat(22), "p".repeat(11), "k".repeat(43)].join(".");
  await page.getByTestId("computers-link").fill(`https://onghost.dev/remote#${code}`);
  await page.getByTestId("computers-connect").click();
  if (takes) return;
  await page
    .getByTestId("computers-open-added")
    .or(page.getByRole("dialog").getByRole("alert"))
    .waitFor();
};

const SETTINGS_PAGES = [
  "general",
  "appearance",
  "chats",
  "voice",
  "shortcuts",
  "agents",
  "plugins",
  "browser",
  "mobile",
  "game",
  "terminal",
  "instructions",
  "memory",
  "experiments",
  "remote",
  "privacy",
  "about",
];

const CHAT_MODES = [
  "settled",
  "streaming",
  "thinking",
  "permission",
  "plan",
  "error",
  "new",
  "diff",
  "recorded-thinking",
  "recorded-tools",
  "terminal-panel",
  "missing-worktree",
  "tasks",
  "tasks-many",
  "working-long",
  "tool-details",
  "rich-answer",
  "file-links",
  "long-output",
  "long-prompt",
  "memory-prompt",
  "memory-notes",
  "focus-group",
  "new-worktree",
  "new-offline",
  "new-setup",
  "new-unavailable",
  "new-plain",
  "queue-starting",
  "queue-working",
  "queue-finishing",
  "queue-answer",
  "queue-held",
  "queue-failed",
  "queue-missing",
];

const OTHER_MODES = [
  "project-chat",
  "customize",
  "project-memory",
  "header-labels",
  "setup-recovery",
  "plugins",
  "plugins-pi",
  "plugins-update",
  "plugins-failed",
  "plugins-progressive",
  "tour",
  "agent-marks",
  "accounts",
  "images",
  "questions",
  "factory",
  "dashboard",
  "automations",
  "project",
  "opening",
  "agent-updates",
  "browser",
  "device",
  "game",
  "canvas",
  "terminal-chat",
  "dictation",
  "steering",
  "worktree-setup",
  "profiles",
  "chat-dialogs",
  "project-tools",
  "git",
  "git-missing",
  "git-conflict",
  "chat-options",
  "instructions",
  "delete-data",
  "agents",
  "agents-installing",
  "new-project",
  "project-settings",
  "clone",
  "clone-running",
  "clone-error",
];

const REMOTE = "preview=settings&page=remote&remote=on";

/** What the other side of a remote access preview does: its relay, or a bot (remoteFixture.ts). */
const plays =
  (name, ...values) =>
  (page) =>
    page.evaluate(([name, values]) => void window.remoteFixture[name](...values), [name, values]);

/** The card that links a bot: opened from the Bots tab, and where links are there from its button. */
const link = (bot, ...steps) =>
  then(
    tab("Bots"),
    async (page) => {
      // WebKit handles the click's own clipboard access. Its context rejects
      // Chromium's permission names on every subsequent page.
      const context = page.context();
      if (context.browser()?.browserType().name() === "chromium")
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    },
    (page) => page.getByTestId(`remote-link-${bot}`).click(),
    ...steps,
  );
const linkChoice = then(tab("Bots"), press("Link a bot"), (page) =>
  page.waitForFunction(() =>
    [...document.querySelectorAll("dialog[open] img")].every((mark) => mark.complete),
  ),
);
const pickBot = (bot) => (page) => page.getByTestId(`bot-pick-${bot}`).click();
const onCard = (id) => (page) => page.getByTestId(`bot-${id}`).click();
/** A question takes no yes in its first moment, in case the press was meant for something else. */
const approve = async (page) => {
  await page.waitForTimeout(800);
  await onCard("approve")(page);
};

/** Why an answer does not get through, as the computer says it. */
const AWAY = "The relay did not answer. Check this computer's connection.";
/** The number is another one while a yes is still on its way, and that is what comes first. */
const tooLate = (...between) => [
  plays("asks"),
  plays("holdsAnswer", "yes", true),
  plays("holdsAnswer", "no", true),
  approve,
  onCard("different"),
  plays("holdsAnswer", "yes", false),
  ...between,
  plays("holdsAnswer", "no", false),
];

/** Every state of that card for a computer nothing reaches yet: its name, the bot, how it comes. */
const LINK_A_BOT = [
  ["grok", "grok"],
  ["copied", "grok", onCard("give")],
  ["last-minutes", "grok", plays("cardLasts", 125_000)],
  ["by-hand", "grok", (page) => page.getByTestId("bot-by-hand").locator("summary").click()],
  ["over", "grok", plays("cardEnds")],
  ["offline", "grok", plays("offline", "The relay cannot be reached.")],
  ["failed", "grok", plays("cardFails", "The relay is busy. Try again in a minute.")],
  ["muse", "muse"],
  ["instinct", "instinct"],
  ["hermes", "hermes"],
  ["hermes-here", "hermes", onCard("where-here")],
  ["hermes-made", "hermes", onCard("where-here"), onCard("give")],
  ["openclaw-here", "openclaw", onCard("where-here")],
  ["poke", "poke"],
  ["dots", "dots"],
  ["claude", "claude"],
  ["other", "other"],
  ["asked", "grok", plays("asks")],
  ["asked-unproven", "muse", plays("asks")],
  ["asked-by-code", "openclaw", onCard("where-away"), plays("asks", { by_code: true })],
  // A program that only says it is Grok Bot: nothing of Grok Bot's stands on its question.
  [
    "asked-self-named",
    "grok",
    plays("asks", { client: { name: "Grok Bot", site: "", proven: false } }),
  ],
  ["asked-any", "other", plays("asks")],
  [
    "asked-stranger",
    "grok",
    plays("asks", { client: { name: "Grok", site: "grok-bots.example.com", proven: true } }),
  ],
  ["different", "grok", plays("asks"), onCard("different")],
  [
    "ending",
    "grok",
    plays("asks"),
    plays("holdsAnswer", "no", true),
    onCard("different"),
    (page) => page.waitForTimeout(400),
  ],
  [
    "not-ended",
    "grok",
    plays("asks"),
    plays("failsAnswer", "no", AWAY),
    onCard("different"),
    (page) => page.getByTestId("bot-not-so").waitFor(),
  ],
  [
    "not-refused",
    "grok",
    plays("asks"),
    plays("failsAnswer", "no", AWAY),
    onCard("refuse"),
    (page) => page.getByTestId("bot-not-so").waitFor(),
  ],
  [
    "still-linked",
    "grok",
    ...tooLate(plays("failsAnswer", "no", AWAY)),
    (page) => page.getByTestId("bot-not-so").waitFor(),
  ],
  // Its link is gone here, and the relay has not said yet that the bot's keys are.
  [
    "still-ending",
    "grok",
    ...tooLate(plays("keepsKeys", AWAY)),
    (page) => page.getByTestId("bot-not-so").waitFor(),
  ],
  ["undone", "grok", ...tooLate(), (page) => page.getByTestId("bot-so").waitFor()],
  ["refused", "grok", plays("asks"), onCard("refuse")],
  ["approved", "grok", plays("asks"), approve],
  ["linked", "grok", onCard("give"), plays("asks"), approve, plays("callsFirst")],
  [
    "key",
    "other",
    (page) => page.getByTestId("bot-by-hand").locator("summary").click(),
    onCard("use-key"),
  ],
  [
    "key-made",
    "other",
    (page) => page.getByTestId("bot-by-hand").locator("summary").click(),
    onCard("use-key"),
    onCard("make-key"),
  ],
  [
    "helper",
    "other",
    (page) => page.getByTestId("bot-by-hand").locator("summary").click(),
    onCard("use-helper"),
    onCard("make-command"),
  ],
];
/** The dialog that makes an automation, walked: past what starts it, and past what it does. */
const AUTOMATION = "preview=automations&case=empty&new";
const itsWork = then(inDialog("Next"), (page) =>
  page
    .getByTestId("schedule-message")
    .fill("Read the new issues, label them and say what needs me."),
);
const itsTime = then(itsWork, inDialog("Next"));
/** A choice of one of the app's dropdowns, by the test id it wears. */
const choose = (id, name) => async (page) => {
  await page.getByTestId(id).click();
  await page.getByRole("option", { name, exact: true }).click();
};
/** The menu of a schedule's row, and one of its entries. */
const schedule = (name, entry) => async (page) => {
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  if (entry) await page.getByRole("menuitem", { name: entry, exact: true }).click();
};

/** The Agents page scrolled to the public list, whose part is under the agents there are. */
const toMoreAgents = async (page) => {
  await page.locator("#settings-more-agents").scrollIntoViewIfNeeded();
  await page.locator("#settings-more-agents").evaluate((part) => part.scrollIntoView());
};
const MORE_AGENTS = [
  { name: "agents-more", tall: true, steps: toMoreAgents },
  {
    name: "agents-more-all",
    tall: true,
    steps: then(toMoreAgents, async (page) => {
      await page
        .getByRole("button", { name: /^Show all/, expanded: false })
        .last()
        .click();
    }),
  },
  ...["old", "none", "waits", "empty"].map((list) => ({
    name: `agents-more-${list}`,
    query: `list=${list}`,
    steps: toMoreAgents,
  })),
  ...[
    ["found", "kimi"],
    ["not-found", "a very long name of an agent that nobody has made so far"],
  ].map(([name, words]) => ({
    name: `agents-more-${name}`,
    steps: then(toMoreAgents, (page) =>
      page.getByRole("searchbox", { name: "Search agents" }).fill(words),
    ),
  })),
  { name: "agents-add", steps: offered("goose") },
  {
    name: "agents-adding",
    query: "adds=slow",
    steps: offered("goose", inDialog("Add"), (page) =>
      page.getByRole("dialog").locator('progress[value="0.5"]').waitFor(),
    ),
  },
  {
    name: "agents-adding-row",
    query: "adds=slow",
    steps: offered("goose", inDialog("Add"), async (page) => {
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Stop adding goose" }).waitFor();
    }),
  },
  {
    name: "agents-add-failed",
    query: "adds=fail",
    steps: offered("goose", inDialog("Add"), (page) =>
      page.getByRole("dialog").getByRole("alert").waitFor(),
    ),
  },
  { name: "agents-added", steps: offered("Gemini CLI", inDialog("Add"), appears("agent-answer")) },
  {
    name: "agents-added-silent",
    query: "adds=silent",
    steps: offered("goose", inDialog("Add"), (page) =>
      page.getByRole("button", { name: "Check again" }).waitFor(),
    ),
  },
  { name: "agents-own", steps: press("Add your own") },
  { name: "agents-own-tried", steps: then(ownAgent("house-agent"), appears("agent-answer")) },
  { name: "agents-own-trying", steps: ownAgent("slow-agent") },
  { name: "agents-own-silent", steps: then(ownAgent("wrong-agent"), appears("own-agent-silent")) },
  {
    name: "agents-own-variables",
    steps: then(press("Add your own"), async (page) => {
      await page.getByText("Variables it starts with").click();
      for (const name of ["HOUSE_URL", "HOUSE_API_KEY"]) {
        await page.getByRole("button", { name: "Add a variable" }).click();
        await page.getByRole("textbox", { name: "Name", exact: true }).last().fill(name);
      }
    }),
  },
  ...[
    ["gemini", "Gemini CLI"],
    ["own", "House agent"],
  ].flatMap(([id, name]) => [
    { name: `agents-${id}-open`, query: "added=gemini,own", tall: true, steps: addedAgent(name) },
    {
      name: `agents-${id}-remove`,
      query: "added=gemini,own",
      steps: then(addedAgent(name), async (page) => {
        await page.getByRole("button", { name: `${name} actions` }).click();
        await page.getByTestId("agent-remove").click();
        await appears("remove-agent")(page);
      }),
    },
  ]),
  ...[
    ["ways", []],
    ["browser", ["Google account"]],
    ["key", ["API key"]],
    ["terminal", ["Its own login"]],
  ].map(([name, way]) => ({
    name: `agents-sign-in-${name}`,
    query: "added=gemini,own&signs=waits",
    steps: then(addedAgent("Gemini CLI"), press("Sign in to Gemini CLI"), async (page) => {
      for (const pressed of way)
        await page.getByTestId("sign-in-ways").getByRole("button", { name: pressed }).click();
    }),
  })),
].map(({ query = "", ...surface }) => ({
  ...surface,
  query: ["preview=agents", query].filter(Boolean).join("&"),
}));

const rules = (kind) => `preview=instructions&rules=${kind}`;
/** "Rules from your chats" at the top of the page's window. */
const toRules = async (page) => {
  const section = page.locator('[data-setting="Rules from your chats"]');
  await section.evaluate((node) => node.scrollIntoView({ block: "start" }));
  return section;
};

export const SURFACES = [
  ...CHAT_MODES.map((mode) => ({ name: `chat-${mode}`, query: `preview=${mode}` })),
  {
    name: "chat-tools-open",
    query: "preview=tool-details",
    // Every call of the turn opened, so each kind (a read, a search, a fetch, an edit, a command,
    // an MCP call) is seen as it reads when someone looks inside.
    steps: async (page) => {
      await page.getByTestId("tool-group").filter({ hasText: "browsed 2 pages" }).click();
      await page.evaluate(() => {
        for (const summary of document.querySelectorAll(".chat-tool-head")) {
          const details = summary.parentElement;
          if (details && !details.open) summary.click();
        }
      });
    },
    tall: true,
  },
  {
    name: "repos",
    query: "preview=calm&chat=calm-empty&repos",
    steps: async (page) => {
      await page
        .getByRole("button", { name: "New chat in storefront", exact: true })
        .press("Enter");
      await page.locator(".folder-line-menu > summary").click();
    },
  },
  {
    name: "several",
    query: "preview=calm&chat=calm-long&several",
    steps: async (page) => {
      await page.getByRole("button", { name: "Compare", exact: true }).click();
      const modal = page.getByRole("dialog", { name: "Compare agents" });
      await modal.getByText("No checks recorded.").waitFor();
      // On narrow screens only the selected result is visible.
      const second = modal.getByRole("button", { name: "Claude Code 2", exact: true });
      if (await second.isVisible()) await second.click();
      await modal.getByText("Passed · 3 checks").first().waitFor();
    },
  },
  {
    name: "beside",
    query: "preview=calm&chat=calm-empty",
    steps: async (page) => {
      await page.getByTestId("composer-input").waitFor();
      if ((page.viewportSize()?.width ?? 0) >= 1200) {
        await page.keyboard.press("Control+Shift+Backslash");
        await page.getByRole("separator", { name: "Resize chats" }).waitFor();
      }
    },
  },
  {
    name: "side-chat",
    query: "preview=settled&agents=lineup",
    steps: async (page) => {
      await page.getByTestId("chat-side").click();
      await page.getByTestId("side-input").waitFor();
    },
  },
  { name: "menu-chat", query: "preview=settled", steps: picker("Chat details and controls") },
  { name: "menu-add", query: "preview=settled", steps: picker("Add to message") },
  { name: "menu-access", query: "preview=settled", steps: picker("Access level") },
  { name: "menu-mode", query: "preview=settled", steps: picker("Working mode") },
  {
    name: "menu-agent",
    query: "preview=settled",
    // Its name is its own text, with the state for a screen reader: no aria-label to go by.
    steps: (page) =>
      page
        .locator("summary")
        .filter({ hasText: /Agent$/ })
        .first()
        .click(),
  },
  {
    name: "menu-account",
    query: "preview=settled",
    steps: (page) => page.locator('summary[aria-label^="Account"]').first().click(),
  },
  {
    name: "menu-model",
    query: "preview=settled",
    steps: modelMenu,
  },
  {
    name: "saved-prompts",
    query: "preview=settings&page=chats",
    steps: async (page) => {
      await page.getByRole("heading", { name: "Saved prompts" }).scrollIntoViewIfNeeded();
    },
  },
  {
    name: "save-prompt",
    query: "preview=new-plain&speed=two",
    steps: async (page) => {
      await page.getByTestId("new-chat-message").fill("Review {file} for {issue}.");
      await page.locator(".chat-add-popover > summary").click();
      await page
        .locator(".chat-add-popover")
        .getByText("Save as a prompt", { exact: true })
        .click();
      await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("Review");
    },
  },
  { name: "quick", query: "preview=quick&speed=two" },
  {
    name: "quick-screen",
    query: "preview=quick&speed=two",
    steps: async (page) => {
      await page.getByRole("button", { name: "Take a picture of the screen" }).click();
      await page.getByRole("button", { name: "Crop screen" }).waitFor();
    },
  },
  {
    name: "no-folder",
    query: "preview=tour&loose=none&noprojects",
    steps: async (page) => {
      await page.getByTestId("new-chat-button").click();
      await page.getByTestId("new-chat-place").waitFor();
    },
  },
  ...["move", "project"].map((action) => ({
    name: `no-folder-${action}`,
    query: "preview=tour&loose",
    steps: async (page) => {
      await page.getByTestId("loose-chats").locator('[data-test-chat-id="loose-k7qd"]').click();
      await page.locator(".chat-header-menu > summary").click();
      await page.getByTestId(`chat-loose-${action}`).click();
      await page.getByRole("dialog").waitFor();
    },
  })),
  // The bolt beside the model, the row in its menu and the mark on a fast turn.
  { name: "new-speed", query: "preview=new-plain&speed=two" },
  { name: "new-speed-menu", query: "preview=new-plain&speed=three", steps: modelMenu },
  { name: "settings-speed", query: "preview=settings&page=general&agent=codex" },
  { name: "speed-off", query: "preview=settled&speed=two" },
  {
    name: "speed-tip",
    query: "preview=settled&speed=two",
    steps: async (page) => {
      await page.getByTestId("speed").getByRole("button").hover();
      await page.waitForTimeout(900);
    },
    hover: true,
  },
  { name: "speed-on", query: "preview=settled&speed=fast" },
  { name: "speed-paused", query: "preview=settled&speed=paused" },
  { name: "speed-three", query: "preview=settled&speed=three", steps: picker("Speed: Standard") },
  { name: "speed-held", query: "preview=settled&speed=held", steps: picker("Speed: Standard") },
  { name: "speed-menu", query: "preview=settled&speed=two", steps: modelMenu },
  { name: "speed-menu-three", query: "preview=settled&speed=three", steps: modelMenu },
  { name: "speed-menu-held", query: "preview=settled&speed=held", steps: modelMenu },
  { name: "speed-working", query: "preview=working-long&speed=fast" },
  {
    name: "search",
    query: "preview=settled",
    steps: (page) => page.getByRole("button", { name: "Search", exact: true }).click(),
  },
  {
    name: "changes",
    query: "preview=diff",
    steps: (page) => page.getByRole("button", { name: "Changes", exact: true }).click(),
  },
  {
    name: "sidebar-collapsed",
    query: "preview=settled",
    steps: (page) => page.getByRole("button", { name: "Collapse sidebar", exact: true }).click(),
  },
  {
    name: "browser-history",
    query: "preview=browser",
    steps: async (page) => {
      await page.locator(".browser-menu > summary").click();
      await page.locator(".browser-menu").getByRole("button", { name: "History" }).click();
      await page.getByTestId("browser-history").waitFor();
    },
  },
  {
    name: "browser-start",
    query: "preview=browser",
    steps: async (page) => {
      await page.getByRole("button", { name: "New tab", exact: true }).click();
      await page.getByTestId("browser-start").waitFor();
    },
  },
  {
    name: "browser-suggest",
    query: "preview=browser",
    steps: async (page) => {
      await page.getByRole("button", { name: "New tab", exact: true }).click();
      await page.getByTestId("browser-start").waitFor();
      await page.getByRole("combobox", { name: "Address and search" }).pressSequentially("lo");
    },
  },
  { name: "whats-new", query: "preview=settled&whats-new=update" },
  // The card of the update that brings Ghost's look, and the one that offers its tour as well.
  { name: "whats-new-look", query: "preview=settled&whats-new=look" },
  { name: "whats-new-before", query: "preview=settled&whats-new=before" },
  { name: "quit", query: "preview=settled&quit" },
  { name: "quit-finishing", query: "preview=settled&quit=finishing" },
  { name: "quit-saving", query: "preview=settled&quit=saving" },
  { name: "setup-welcome", query: "preview=setup", steps: onboarding(0) },
  { name: "setup-agents", query: "preview=setup", steps: onboarding(1) },
  ...MORE_AGENTS,
  { name: "setup-project", query: "preview=setup", steps: onboarding(2) },
  { name: "setup-extras", query: "preview=setup", steps: onboarding(3) },
  { name: "setup-bots", query: "preview=setup", steps: onboarding(3, /^Link a bot/) },
  {
    name: "setup-link-a-bot",
    query: "preview=setup",
    steps: then(onboarding(3, /^Link a bot/), (page) =>
      page.getByTestId("setup-link-grok").click(),
    ),
  },
  {
    name: "setup-bot-linked",
    query: "preview=setup",
    // One of the four that stand in the picture, and one that joins them.
    steps: async (page) => {
      await onboarding(3, /^Link a bot/)(page);
      for (const bot of ["muse", "claude"]) {
        await page.getByTestId(`setup-link-${bot}`).click();
        await page.getByTestId("bot-give").waitFor();
        await plays("asks")(page);
        await approve(page);
        await plays("callsFirst")(page);
        await onCard("done")(page);
      }
    },
  },
  { name: "setup-phone", query: "preview=setup", steps: onboarding(3, /^Test mobile apps/) },
  {
    name: "tour-offer",
    query: "preview=tour&offer",
    steps: (page) => page.getByTestId("tour-offer").waitFor(),
  },
  {
    name: "tour-topics",
    query: "preview=tour&go",
    steps: (page) => page.getByTestId("tour-topics").waitFor(),
  },
  {
    name: "tour-stop",
    query: "preview=tour&go&open",
    steps: async (page) => {
      await page.getByTestId("tour-topic-tools").click();
      await page.locator('[data-stop="chat-view"][data-placed]').waitFor();
      await page.locator('[data-testid="tour-ghost"]:not([data-flying])').waitFor();
    },
  },
  ...OTHER_MODES.map((mode) => ({ name: mode, query: `preview=${mode}` })),
  {
    name: "images-document",
    query: "preview=images",
    steps: async (page) => {
      await page.getByRole("button", { name: "View Brief.pdf", exact: true }).click();
      await page.getByRole("dialog", { name: "Brief.pdf" }).waitFor();
    },
  },
  {
    name: "images-viewed",
    query: "preview=images",
    steps: async (page) => {
      await page.getByTestId("worked-for").click();
      await page.getByTestId("tool-group").click();
      const image = page.getByRole("button", { name: "View controls.png", exact: true });
      await image.locator("img").waitFor();
      await image.scrollIntoViewIfNeeded();
    },
  },
  // The lists with nothing in them yet, each with its drawing.
  { name: "project-memory-empty", query: "preview=project-memory&notes=0", tall: true },
  { name: "customize-empty", query: "preview=customize&agents=0" },
  ...SETTINGS_PAGES.map((page) => ({
    name: `settings-${page}`,
    query: `preview=settings&page=${page}`,
    tall: true,
  })),
  // A project: its heading's menu, each tab of its page, and Software Factory over the window.
  {
    name: "project-heading-menu",
    query: "preview=factory&closed",
    steps: (page) => page.getByTestId("project-menu").click(),
  },
  { name: "project-chats", query: "preview=project&tab=chats" },
  { name: "project-variables", query: "preview=project&tab=variables" },
  {
    name: "project-variables-unavailable",
    query: "preview=project&case=unavailable&tab=variables",
  },
  { name: "project-factory-section", query: "preview=project&factory" },
  { name: "factory-empty", query: "preview=factory&case=empty" },
  { name: "factory-paused", query: "preview=factory&case=paused" },
  { name: "factory-task", query: "preview=factory&task" },
  ...["Agents", "Context", "Decisions", "Routines"].map((name) => ({
    name: `factory-${name.toLowerCase()}`,
    query: "preview=factory",
    steps: tab(name),
  })),
  { name: "factory-off", query: "preview=factory&off" },
  { name: "settings-factory", query: "preview=settings&factory&page=factory", tall: true },
  { name: "composer-variables", query: "preview=composer-variables", steps: composerMenu },
  { name: "composer-variables-dialog", query: "preview=composer-variables", steps: composerDialog },
  { name: "composer-variables-key", query: "preview=composer-variables", steps: composerKey },
  // The account a chat runs on, near its limit and past it.
  { name: "chat-usage-near", query: "preview=settled&usage=near" },
  {
    name: "menu-account-near",
    query: "preview=settled&usage=near",
    steps: (page) => page.locator('summary[aria-label^="Account"]').first().click(),
  },
  { name: "queue-limited", query: "preview=queue-limited&agents=lineup" },
  // What a limit can come to in its card (src/dev/limitFixture.ts), and the clock in the sidebar.
  ...["alone", "days", "later", "unknown", "planned", "over", "going", "failed"].map((kind) => ({
    name: `queue-limited-${kind}`,
    query: `preview=queue-limited&agents=lineup&limit=${kind}`,
  })),
  { name: "remote-signed-out", query: `${REMOTE}&account=out&plan=unsigned`, tall: true },
  { name: "remote-free", query: `${REMOTE}&account=free`, tall: true },
  { name: "remote-plus", query: `${REMOTE}&account=plus`, tall: true },
  { name: "remote-late", query: `${REMOTE}&account=late`, tall: true },
  // The plan by computers: room for one more, this one in the last place, none for this one, an
  // account that could not be asked, and a relay from before computers were counted.
  { name: "remote-room", query: `${REMOTE}&account=free&plan=room`, tall: true },
  { name: "remote-taken", query: `${REMOTE}&account=free&plan=taken`, tall: true },
  { name: "remote-full", query: `${REMOTE}&account=free&plan=full`, tall: true },
  { name: "remote-unchecked", query: `${REMOTE}&account=free&plan=unchecked`, tall: true },
  { name: "remote-over", query: `${REMOTE}&account=free&plan=over`, tall: true },
  // The site lets the account sign in on no more computers.
  { name: "remote-many-computers", query: `${REMOTE}&account=full`, tall: true },
  { name: "remote-paywall-later", query: `${REMOTE}&account=free&paywall=later`, tall: true },
  { name: "remote-billing-off", query: `${REMOTE}&account=free&billing=off`, tall: true },
  { name: "remote-off", query: "preview=settings&page=remote&account=plus", tall: true },
  { name: "remote-bots", query: `${REMOTE}&account=plus`, steps: tab("Bots"), tall: true },
  {
    name: "remote-bots-none",
    query: "preview=settings&page=remote&account=plus",
    steps: tab("Bots"),
    tall: true,
  },
  {
    name: "remote-automations",
    query: `${REMOTE}&account=plus`,
    steps: tab("Automations"),
    tall: true,
  },
  {
    name: "remote-automations-none",
    query: "preview=settings&page=remote&account=plus",
    steps: tab("Automations"),
    tall: true,
  },
  { name: "remote-device-open", query: `${REMOTE}&account=plus`, steps: open("Travel") },
  {
    name: "remote-browser-open",
    query: `${REMOTE}&account=plus`,
    steps: then(open("iPhone (Safari)"), (page) =>
      page.evaluate(() => window.remoteFixture.hears("device-phone")),
    ),
  },
  {
    name: "remote-bot-open",
    query: `${REMOTE}&account=plus`,
    steps: then(tab("Bots"), open("Grok Bot")),
  },
  {
    name: "remote-automation-open",
    query: `${REMOTE}&account=plus`,
    steps: then(tab("Automations"), open("CI failures")),
  },
  { name: "remote-link-a-bot", query: `${REMOTE}&account=plus`, steps: linkChoice },
  ...LINK_A_BOT.map(([name, bot, ...steps]) => ({
    name: `remote-link-${name}`,
    query: "preview=settings&page=remote&account=plus",
    steps: link(bot, ...steps),
  })),
  {
    name: "remote-link-getting",
    query: "preview=settings&page=remote&account=plus",
    steps: then(plays("holdsCard", true), link("openclaw"), (page) => page.waitForTimeout(400)),
  },
  {
    // A bot that was signed out signs in again, at the address its link has.
    name: "remote-link-renews",
    query: `${REMOTE}&account=plus`,
    steps: then(
      linkChoice,
      pickBot("grok"),
      plays(
        "signsOut",
        "bot-grok",
        "An old key of this bot was used again, so somebody may have a copy of it. Ghost ended all its keys.",
        { full: true, ship: true, ship_unasked: true },
      ),
      plays("asks", { kind: "grok", renews: "bot-grok" }),
    ),
  },
  {
    name: "remote-link-again",
    query: `${REMOTE}&account=plus`,
    steps: then(linkChoice, pickBot("grok"), plays("asks")),
  },
  {
    name: "remote-link-off",
    query: `${REMOTE}&account=plus`,
    steps: then(
      (page) => page.getByRole("switch", { name: "Remote access", exact: true }).click(),
      linkChoice,
      pickBot("muse"),
    ),
  },
  {
    name: "remote-link-full",
    query: `${REMOTE}&account=full&plan=full`,
    steps: then(linkChoice, pickBot("muse")),
  },
  {
    name: "remote-link-signed-out",
    query: "preview=settings&page=remote&account=out",
    steps: link("grok"),
  },
  {
    name: "remote-call-back",
    query: `${REMOTE}&account=plus`,
    steps: then(tab("Bots"), open("Grok Bot"), (page) =>
      page.getByTestId("remote-bot-callback").click(),
    ),
  },
  { name: "remote-pair-a-device", query: `${REMOTE}&account=plus`, steps: press("Pair a device") },
  {
    name: "remote-paired",
    query: `${REMOTE}&account=plus`,
    steps: then(press("Pair a device"), (page) =>
      page.evaluate(() => window.remoteFixture.pairDevice("Pixel (Chrome)")),
    ),
  },
  {
    name: "remote-new-automation",
    query: `${REMOTE}&account=plus`,
    steps: then(tab("Automations"), press("New automation")),
  },
  // Over the chats, where it is opened from: the sidebar's button says what Ghost switched off, and
  // so does the bell.
  { name: "automations-sidebar", query: "preview=automations&window" },
  {
    name: "automations-over-chats",
    query: "preview=automations&window",
    steps: (page) => page.getByTestId("automations-button").click(),
  },
  {
    name: "automations-notice",
    query: "preview=automations&window",
    steps: (page) => page.getByTestId("notifications-bell").click(),
  },
  { name: "automations-remote", query: "preview=automations&remote=on", tall: true },
  { name: "automations-empty", query: "preview=automations&case=empty", tall: true },
  { name: "automations-error", query: "preview=automations&case=error" },
  { name: "automations-most", query: "preview=automations&case=most", tall: true },
  { name: "automations-long", query: "preview=automations&case=long&remote=on", tall: true },
  { name: "automations-signed-out", query: "preview=automations&case=empty&account=out&remote=on" },
  {
    name: "automations-fold",
    query: AUTOMATION.replace("&new", ""),
    steps: (page) => page.getByText("How schedules run").click(),
    tall: true,
  },
  {
    name: "automations-refused",
    query: "preview=automations",
    steps: then(
      (page) =>
        page.evaluate(() =>
          window.schedulesFixture.refuse(
            "3 schedules work already, which is the most at a time. Run it when one is done.",
          ),
        ),
      schedule("Morning triage", "Run now"),
    ),
  },
  { name: "automations-menu", query: "preview=automations", steps: schedule("Morning triage") },
  {
    name: "automations-delete",
    query: "preview=automations",
    steps: schedule("Update the dependencies", "Delete…"),
  },
  { name: "automations-new", query: AUTOMATION },
  { name: "automations-new-what", query: AUTOMATION, steps: itsWork },
  {
    name: "automations-new-codex",
    query: AUTOMATION,
    steps: then(itsWork, choose("schedule-agent", "Codex"), (page) =>
      page.getByTestId("schedule-access-full_auto").check(),
    ),
  },
  {
    name: "automations-new-full-only",
    query: AUTOMATION,
    steps: then(itsWork, choose("schedule-agent", "Grok Build")),
  },
  { name: "automations-new-when", query: AUTOMATION, steps: itsTime },
  {
    name: "automations-new-days",
    query: AUTOMATION,
    steps: then(itsTime, choose("schedule-often", "On chosen days"), (page) =>
      page.getByRole("checkbox", { name: "Sunday" }).check(),
    ),
  },
  {
    name: "automations-new-wrong",
    query: AUTOMATION,
    steps: then(itsTime, choose("schedule-often", "Every few minutes"), async (page) => {
      await page.getByTestId("schedule-every").fill("5");
      await page.getByText("Leave at least 15 minutes").waitFor();
    }),
  },
  {
    name: "automations-new-no-project",
    query: "preview=automations&case=no-project&new",
    steps: inDialog("Next"),
  },
  {
    name: "automations-new-no-agent",
    query: "preview=automations&case=no-agent&new",
    steps: inDialog("Next"),
  },
  {
    name: "automations-new-most",
    query: "preview=automations&case=most&account=out&new",
  },
  {
    name: "automations-new-address",
    query: AUTOMATION,
    steps: then((page) => page.getByTestId("automation-starts-sent").check(), inDialog("Next")),
  },
  {
    name: "automations-new-address-shown",
    query: AUTOMATION,
    steps: then(
      (page) => page.getByTestId("automation-starts-sent").check(),
      inDialog("Next"),
      (page) =>
        page
          .getByRole("textbox", { name: "What its agent does with what is sent" })
          .fill("Fix what the failed check reports."),
      inDialog("Create automation"),
      (page) => page.getByRole("textbox", { name: "Automation address" }).waitFor(),
    ),
  },
  {
    name: "automations-edit",
    query: "preview=automations",
    steps: then(schedule("Update the dependencies", "Edit"), (page) =>
      page.getByRole("tab", { name: "When it runs" }).click(),
    ),
  },
  {
    name: "automations-edit-stopped",
    query: "preview=automations",
    steps: schedule("Run the benchmarks", "Edit"),
  },
  {
    name: "remote-ghost-plus",
    query: `${REMOTE}&account=free`,
    steps: (page) => page.getByTestId("account-upgrade").click(),
  },
  // The other computers this one uses: their tab, a row opened, the dialog's two steps, and what
  // each can say. A frame stands in for a computer's page (dev/computersFixture.ts).
  {
    name: "remote-computers",
    query: `${REMOTE}&account=plus&computers=${COMPUTERS}`,
    steps: tab("Computers"),
    tall: true,
  },
  {
    name: "remote-computers-none",
    query: "preview=settings&page=remote&account=plus",
    steps: tab("Computers"),
    tall: true,
  },
  {
    name: "remote-computers-unavailable",
    query: `${REMOTE}&account=plus&computers-off`,
    steps: tab("Computers"),
    tall: true,
  },
  {
    name: "remote-computer-open",
    query: `${REMOTE}&account=plus&computers=studio:removed`,
    steps: then(tab("Computers"), open("studio")),
  },
  {
    name: "remote-computer-untold",
    query: `${REMOTE}&account=plus&computers=studio:ready,attic:away`,
    steps: then(tab("Computers"), open("attic"), async (page) => {
      await page.getByRole("button", { name: "Remove attic" }).click();
      await page.getByTestId("computers-untold").waitFor();
    }),
  },
  { name: "remote-add-a-computer", query: `${REMOTE}&account=plus`, steps: addComputer() },
  {
    name: "remote-add-a-computer-busy",
    query: `${REMOTE}&account=plus`,
    steps: addComputer("b", 60_000),
  },
  {
    name: "remote-add-a-computer-refused",
    query: `${REMOTE}&account=plus`,
    steps: addComputer("o"),
  },
  { name: "remote-computer-added", query: `${REMOTE}&account=plus`, steps: addComputer("a") },
  { name: "remote-computer-added-quiet", query: `${REMOTE}&account=plus`, steps: addComputer("q") },
  { name: "computers-sidebar", query: `preview=computers&chat&computers=${COMPUTERS}` },
  { name: "computers-open", query: "preview=computers&open=studio" },
  {
    name: "computers-folded",
    query: "preview=computers&open=studio&computers=studio:ready,attic:ready:3",
    steps: (page) => page.getByRole("button", { name: "Collapse sidebar", exact: true }).click(),
  },
  ...["away", "signed_out", "paused", "elsewhere", "removed", "unpaired", "version"].map(
    (state) => ({
      name: `computers-${state.replace("_", "-")}`,
      query: `preview=computers&open=studio&computers=studio:${state}`,
    }),
  ),
  ...["opening", "unreached", "stopped"].map((state) => ({
    name: `computers-${state}`,
    query: "preview=computers&open=studio&computers=studio:ready",
    steps: async (page) => {
      await page.getByTestId("computer-page").waitFor();
      await page.evaluate(
        (now) => window.computersFixture.say("studio", { state: now, open: false }),
        state,
      );
      await page
        .getByTestId(state === "opening" ? "computer-opening" : "computer-halted")
        .waitFor();
    },
  })),
  { name: "computers-unavailable", query: "preview=computers&open=studio&computers-off" },
  {
    name: "computers-bell",
    query: "preview=computers&open=studio",
    steps: (page) => page.getByTestId("notifications-bell").click(),
  },
  // The chat's other moments: one that opens, one that could not, and how a turn ends.
  ...[
    "launch",
    "answered",
    "outcomes",
    "refused",
    "history",
    "history-question",
    "partial-message",
    "partial-work",
    "queue-notes",
  ].map((mode) => ({ name: `chat-${mode}`, query: `preview=${mode}` })),
  { name: "chat-unread", query: "preview=settled&unread" },
  { name: "chat-stopped", query: "preview=settled&stopped" },
  { name: "chat-sign-in", query: "preview=settled&agent=signin" },
  { name: "chat-agent-missing", query: "preview=settled&agent=missing&agents=lineup" },
  { name: "chat-lineup", query: "preview=settled&agents=lineup&roles=1" },
  { name: "chat-plan-long", query: "preview=plan&longPlan&allows" },
  { name: "chat-plan-only", query: "preview=plan&edits=none" },
  { name: "chat-calm", query: "preview=calm" },
  { name: "chat-film", query: "preview=film" },
  {
    name: "chat-typed",
    query: "preview=settled",
    steps: async (page) => {
      await page.getByTestId("composer-input").click();
      await page.keyboard.type("Make the empty state calmer");
    },
  },
  {
    name: "chat-working-typed",
    query: "preview=steering",
    steps: async (page) => {
      await page.getByTestId("composer-input").click();
      await page.keyboard.type("Then run the unit tests");
    },
  },
  {
    name: "chat-queued",
    query: "preview=steering",
    steps: async (page) => {
      const input = page.getByTestId("composer-input");
      for (const text of ["Then run the unit tests", "Update the changelog"]) {
        await input.fill(text);
        await input.press("Enter");
      }
      await page.getByTestId("queued-prompt").nth(1).waitFor();
      await page.getByTestId("queued-edit").first().click();
      await page.getByTestId("queued-edit-input").waitFor();
    },
  },
  // A message sent at once while a turn runs: into the turn, or instead of it. The button says
  // which, and so does the line beside it; what the turn did not take is back, with the reason.
  { name: "queue-send-now", query: "preview=steering&queued=2" },
  { name: "queue-stop-and-send", query: "preview=steering&case=unsupported&queued=2" },
  { name: "queue-held-working", query: "preview=steering&case=unsupported&queued=3&held=stop" },
  { name: "queue-unconfirmed", query: "preview=steering&queued=2&held=unconfirmed" },
  {
    name: "queue-send-now-refused",
    query: "preview=steering&queued=2",
    steps: async (page) => {
      await page.getByTestId("queue-send-now").click();
      await page.locator('[data-steering-state="pending"]').waitFor();
      await page.getByRole("button", { name: "Reject", exact: true }).click();
      await page.getByTestId("queued-error").waitFor();
    },
  },
  {
    name: "chat-steer-waiting",
    query: "preview=steering",
    steps: async (page) => {
      await page.getByTestId("composer-input").fill("Skip the slow ones");
      await page.getByTestId("composer-steer").click();
      await page.getByRole("button", { name: "Take", exact: true }).click();
      await page.locator('[data-steering-state="waiting"]').waitFor();
    },
  },
  // What an agent asks for, in each shape its request can have.
  ...[
    "script",
    "terminal",
    "rule",
    "rules",
    "sandbox",
    "hidden",
    "cut",
    "edit",
    "ends",
    "line",
  ].map((ask) => ({ name: `ask-${ask}`, query: `preview=permission&ask=${ask}` })),
  ...["startup", "turn", "mixed", "permission-first", "group", "form", "own-form", "link"].map(
    (scenario) => ({
      name: `questions-${scenario}`,
      query: `preview=questions&case=${scenario}`,
      steps: async (page) => {
        const ask = page.getByRole("button", { name: "Ask question", exact: true });
        if (await ask.count()) await ask.click();
      },
    }),
  ),
  // Rows and calls under the pointer: what shows only there.
  {
    name: "hover-new-chat",
    query: "preview=tour",
    hover: true,
    steps: (page) => page.getByRole("button", { name: "New chat", exact: true }).first().hover(),
  },
  {
    name: "hover-chat-row",
    query: "preview=tour",
    hover: true,
    steps: (page) => page.locator(".chat-row").nth(1).hover(),
  },
  {
    name: "hover-tool",
    query: "preview=permission",
    hover: true,
    steps: (page) => page.getByTestId("tool-group").first().hover(),
  },
  {
    name: "hover-message",
    query: "preview=settled",
    hover: true,
    steps: (page) => page.locator(".chat-user").first().hover(),
  },
  {
    name: "hover-settings-row",
    query: "preview=settings&page=agents",
    hover: true,
    steps: (page) => page.locator(".agent-row").nth(1).hover(),
  },
  // The sidebar: full, scrolled, empty, folded, and while its lists are read.
  { name: "sidebar-busy", query: "preview=settled&sidebar=busy" },
  {
    name: "sidebar-scrolled",
    query: "preview=tour&sidebar&long",
    steps: (page) =>
      page.locator(".chat-project-scroll").evaluate((list) => {
        list.scrollTop = 120;
      }),
  },
  // Chats set aside until later: the way to them, their list, and the list with none left.
  { name: "sidebar-aside", query: "preview=tour&aside" },
  { name: "sidebar-snoozed", query: "preview=tour&aside", steps: snoozedList },
  {
    name: "sidebar-snoozed-hover",
    query: "preview=tour&aside",
    hover: true,
    steps: then(snoozedList, (page) => page.locator(".chat-row").first().hover()),
  },
  {
    name: "sidebar-snoozed-none",
    query: "preview=tour&aside",
    steps: then(snoozedList, async (page) => {
      const back = page.getByTestId("chat-row-wake");
      for (let left = await back.count(); left > 0; left--) {
        await page.locator(".chat-row").first().hover();
        await back.first().click();
        await page.waitForFunction(
          (rows) => document.querySelectorAll(".chat-row").length < rows,
          left,
        );
      }
    }),
  },
  // Setting a chat aside: the times, a time of one's own, a refusal, and what the chat says then.
  { name: "set-aside", query: "preview=tour&aside&open", steps: setAside },
  {
    name: "set-aside-own",
    query: "preview=tour&aside&open",
    steps: then(setAside, inDialog("Choose a time…")),
  },
  {
    name: "set-aside-refused",
    query: "preview=tour&aside&open",
    steps: then(setAside, inDialog("Choose a time…"), async (page) => {
      await page.getByTestId("set-aside-time").fill("2026-01-01T09:00");
      await page.getByRole("button", { name: "Set aside", exact: true }).click();
      await page.getByRole("alert").waitFor();
    }),
  },
  { name: "set-aside-chat", query: "preview=tour&aside&open=tour-payments" },
  {
    name: "set-aside-options",
    query: "preview=tour&aside",
    steps: then(snoozedList, async (page) => {
      await page.locator(".chat-row").first().click({ button: "right" });
      await page.getByRole("dialog").waitFor();
    }),
  },
  { name: "sidebar-mac", query: "preview=settled&os=macos" },
  {
    name: "sidebar-mac-folded",
    query: "preview=settled&os=macos",
    steps: (page) => page.getByRole("button", { name: "Collapse sidebar", exact: true }).click(),
  },
  { name: "sidebar-glass", query: "preview=settled&glass=mica" },
  { name: "opening-waiting", query: "preview=opening&late=600000" },
  { name: "opening-fault", query: "preview=opening&fail&late=50" },
  { name: "opening-empty", query: "preview=opening&empty&late=50" },
  { name: "opening-window", query: "preview=tour&open&late=600000" },
  { name: "first-run", query: "preview=first-run", steps: onboarding(0) },
  { name: "first-run-toured", query: "preview=first-run&toured", steps: onboarding(0) },
  // Tasks beside the chat.
  {
    name: "tasks-panel",
    query: "preview=tasks",
    steps: async (page) => {
      await page.getByTestId("task-pill").nth(1).click();
      await page.getByTestId("task-panel").getByText("Prompt", { exact: true }).click();
    },
  },
  {
    name: "tasks-menu",
    query: "preview=tasks-many",
    steps: async (page) => {
      await page.getByTestId("task-overflow").click();
      await page.locator(".chat-task-menu").waitFor();
    },
  },
  // Pages of the window with less, more or something wrong.
  { name: "dashboard-empty", query: "preview=dashboard&case=empty" },
  { name: "dashboard-busy", query: "preview=dashboard&case=busy" },
  { name: "dashboard-live", query: "preview=dashboard&case=live" },
  // Pull requests and issues: every group, why there is none, what strangers write, and Linear.
  { name: "pulls", query: "preview=pulls", steps: heard },
  {
    name: "pulls-done",
    query: "preview=pulls",
    steps: then(heard, (page) => page.getByText("merged or closed in the last").click()),
    tall: true,
  },
  ...["empty", "waiting", "no_program", "signed_out", "no_repository", "rate_limited"].map(
    (kind) => ({ name: `pulls-${kind}`, query: `preview=pulls&case=${kind}` }),
  ),
  ...["kept", "partly", "hostile"].map((kind) => ({
    name: `pulls-${kind}`,
    query: `preview=pulls&case=${kind}`,
    steps: heard,
  })),
  {
    name: "pulls-refused",
    query: "preview=pulls",
    steps: then(heard, async (page) => {
      const row = page.getByTestId("pull-row").nth(1);
      await row.getByTestId("work-start-chat").click();
      await page.getByTestId("work-failed").waitFor();
    }),
  },
  { name: "issues", query: "preview=pulls&tab=issues", steps: heardIssues },
  { name: "issues-linear", query: "preview=pulls&tab=issues&linear=more", steps: heardIssues },
  { name: "issues-refused", query: "preview=pulls&tab=issues&linear=refused", steps: heardIssues },
  { name: "issues-hostile", query: "preview=pulls&tab=issues&case=hostile", steps: heardIssues },
  { name: "issues-offline", query: "preview=pulls&tab=issues&case=offline&linear=on" },
  {
    name: "issues-key",
    query: "preview=pulls&tab=issues",
    steps: then(heardIssues, async (page) => {
      await page.getByTestId("linear-add-key").click();
      await page.getByTestId("linear-key").fill("wrong");
      await page.getByTestId("linear-key-save").click();
      await page.getByTestId("linear-key-error").waitFor();
    }),
  },
  ...["issues", "issues-hostile"].map((name) => ({
    name: `${name}-reader`,
    query: `preview=pulls&tab=issues${name === "issues" ? "" : "&case=hostile"}`,
    steps: then(heardIssues, async (page) => {
      await page.getByTestId("issue-row").first().locator(".pulls-title").click();
      await page.getByTestId("issue-text").waitFor();
    }),
  })),
  { name: "project-bare", query: "preview=project&case=bare&tab=settings" },
  { name: "project-kept", query: "preview=project&kept" },
  { name: "factory-none", query: "preview=factory&case=none" },
  { name: "factory-two", query: "preview=factory&two" },
  { name: "factory-routes-fail", query: "preview=settings&factory&page=factory&routes=fail" },
  ...["none", "code", "nocapture", "unavailable"].map((kind) => ({
    name: `accounts-${kind}`,
    query: `preview=accounts&accounts=${kind}`,
  })),
  ...["exited", "omitted"].map((kind) => ({
    name: `terminal-chat-${kind}`,
    query: `preview=terminal-chat&case=${kind}`,
  })),
  { name: "terminal-agent", query: "preview=terminal-panel&agent=1" },
  { name: "terminal-starting", query: "preview=terminal-panel&tabs=1&starting" },
  ...["denied", "missing", "unsupported"].map((kind) => ({
    name: `dictation-${kind}`,
    query: `preview=dictation&case=${kind}`,
    steps: dictate(),
  })),
  {
    name: "dictation-running",
    query: "preview=dictation",
    steps: dictate("Hear words", "Pause", "Hear words"),
  },
  {
    name: "dictation-draft",
    query: `preview=dictation&draft=${encodeURIComponent("Look at the message box first.")}`,
    steps: dictate("Hear words"),
  },
  // The panes beside a chat, in each state their setup and their running have.
  ...[
    "setup",
    "offer",
    "downloading",
    "failed",
    "slow",
    "starting",
    "live",
    "stopped",
    "phone",
    "off",
    "mac",
    "mac-missing",
    "iphone-starting",
    "iphone",
  ].map((state) => ({ name: `device-${state}`, query: `preview=device&state=${state}` })),
  ...[
    "none",
    "web",
    "unity",
    "unreal",
    "roblox",
    "bevy",
    "unsupported",
    "looking",
    "get",
    "fetching",
    "unpacking",
    "fetch-failed",
    "too-old",
    "starting",
    "running",
    "frozen",
    "agent",
    "errors",
    "ended",
    "no-tools",
    "remote",
    "off",
  ].map((state) => ({ name: `game-${state}`, query: `preview=game&state=${state}` })),
  { name: "browser-full", query: "preview=browser&full=1" },
  {
    name: "git-changes",
    query: "preview=git&changes&live",
  },
  { name: "git-plain-folder", query: "preview=git&non-git&live" },
  // Dialogs and what they say at each of their ends.
  {
    name: "export-saved",
    query: "preview=chat-dialogs&dialog=export",
    steps: async (page) => {
      await page.getByRole("button", { name: "Choose where to save", exact: true }).click();
      await page.getByRole("button", { name: /^(Done|Try again)$/ }).waitFor();
    },
  },
  {
    name: "export-failed",
    query: "preview=chat-dialogs&dialog=export&case=fail",
    steps: async (page) => {
      await page.getByRole("button", { name: "Choose where to save", exact: true }).click();
      await page.getByRole("button", { name: /^(Done|Try again)$/ }).waitFor();
    },
  },
  {
    name: "debug-bundle",
    query: "preview=chat-dialogs&dialog=debug",
    steps: async (page) => {
      await page.getByRole("button", { name: "Prepare preview", exact: true }).click();
      await page.locator(".debug-bundle-text, .chat-export-error").first().waitFor();
    },
  },
  {
    name: "worktree-menu",
    query: "preview=new-worktree",
    steps: async (page) => {
      await page.getByTestId("new-chat-worktree").locator("summary").click();
      await page.locator(".new-chat-worktree-panel").waitFor();
    },
  },
  {
    name: "missing-recreate",
    query: "preview=missing-worktree",
    steps: async (page) => {
      await page.getByRole("button", { name: "Recreate folder", exact: true }).click();
      await page.getByRole("dialog", { name: "Recreate the deleted folder?" }).waitFor();
    },
  },
  ...["-worktrees", "-macos", "&case=fail"].map((kind) => ({
    name: `delete-data${kind.replace("&case=", "-")}`,
    query: `preview=delete-data${kind}`,
  })),
  ...["per-agent", "conflict", "drift", "large", "review", "recovery"].map((kind) => ({
    name: `instructions-${kind}`,
    query: `preview=instructions-${kind}`,
  })),
  // "Rules from your chats" on that page: as each look leaves it, then what a press brings.
  ...["new", "reading", "asked", "none", "few", "nothing-new", "failed"].map((kind) => ({
    name: `rules-${kind}`,
    query: rules(kind),
    steps: toRules,
  })),
  // Where the page of the agents is, which has the way out.
  {
    name: "rules-no-agent",
    query: "preview=settings&page=instructions&rules=no-agent",
    steps: toRules,
  },
  ...["eight", "opposed", "long"].map((kind) => ({
    name: `rules-${kind}`,
    query: rules(kind),
    steps: toRules,
    tall: true,
  })),
  ...Object.entries({
    why: async (section) => {
      for (const fold of await section.locator("summary").all()) await fold.click();
    },
    change: (section) => section.getByRole("button", { name: /^Change “Run the tests/ }).click(),
    refused: (section) => section.getByRole("button", { name: /^No to “Answer in short/ }).click(),
    review: (section) => section.getByRole("button", { name: "Add 3 rules" }).click(),
    forget: (section) => section.getByRole("button", { name: "Forget these" }).click(),
    added: async (section, page) => {
      await section.getByRole("button", { name: "Add 3 rules" }).click();
      for (const place of ["Everywhere", "auracode", "Website"]) {
        const dialog = page.getByRole("dialog").filter({ hasText: `${place}, ` });
        await dialog.getByRole("button", { name: "Apply" }).click();
      }
      await section.getByText("Added 3 rules.").waitFor();
    },
  }).map(([kind, press]) => ({
    name: `rules-${kind}`,
    query: rules("three"),
    steps: async (page) => press(await toRules(page), page),
  })),
  ...["busy", "unsaved"].map((kind) => ({
    name: `profiles-${kind}`,
    query: `preview=profiles&case=${kind}`,
  })),
  // An update as it is offered, and what each case comes to once its button is pressed.
  ...Object.entries({
    available: null,
    ready: null,
    downloading: (panel) => panel.getByRole("progressbar", { name: "Update download" }),
    newer: (panel) => panel.getByRole("heading", { name: "Ghost 0.1.1573" }),
    busy: (panel) => panel.getByText("Finishing a commit in “Site”."),
    kept: (panel) => panel.getByRole("button", { name: "Install and restart" }),
    unsaved: (panel) => panel.getByRole("button", { name: "Restart Ghost" }),
    fail: (panel) => panel.getByRole("alert"),
  }).map(([kind, comes]) => ({
    name: `update-${kind}`,
    query: `preview=agent-updates&app-update=${kind === "downloading" ? "available" : kind}`,
    steps: async (page) => {
      await page.locator(".app-update > summary").click();
      if (!comes) return;
      const panel = page.getByRole("region", { name: "Update Ghost" });
      await panel.getByRole("button", { name: "Update and restart", exact: true }).click();
      await comes(panel).waitFor();
    },
  })),
  { name: "agent-updates-legal", query: "preview=agent-updates&legal=new" },
  // One tool page of Settings with its tool off, a search that finds nothing, and a waiting page.
  { name: "settings-voice-missing", query: "preview=settings&page=voice&speech=missing" },
  { name: "settings-voice-larger", query: "preview=settings&page=voice&larger=downloaded" },
  { name: "settings-browser-off", query: "preview=settings&page=browser&media=off" },
  { name: "settings-unsigned", query: "preview=settings&page=about&unsigned" },
  { name: "settings-memory-folder", query: "preview=settings&page=memory&scope=folder" },
  { name: "settings-waiting", query: "preview=settings&page=agents&late=600000" },
  { name: "scenes", query: "preview=scenes", tall: true },
  { name: "agent-windows", query: "preview=agent-windows&agent=claude" },
  { name: "agent-windows-hermes", query: "preview=agent-windows&agent=hermes" },
  // Parts with a page of their own.
  ...["normal", "stale", "missing"].map((kind) => ({
    name: `agent-installations-${kind}`,
    page: "/scripts/fixtures/agent-installations.html",
    query: `case=${kind}`,
    steps: async (page) => {
      await page.getByRole("button", { name: "Choose executable" }).click();
      await page.getByRole("radio").nth(2).waitFor();
      if (kind !== "stale") return;
      await page.getByRole("radio").nth(1).check();
      await page.getByRole("button", { name: "Use this executable" }).click();
      await page.getByRole("alert").waitFor();
    },
  })),
  { name: "chat-auth", page: "/scripts/fixtures/chat-auth.html", query: "status" },
  ...["waits", "refused"].map((kind) => ({
    name: `chat-auth-${kind}`,
    page: "/scripts/fixtures/chat-auth.html",
    query: `status&${kind}`,
    steps: async (page) => {
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      const ends = kind === "waits" ? "passed" : "failed";
      await page.locator(`dialog[data-outcome="${ends}"]`).waitFor({ timeout: 15_000 });
    },
  })),
  { name: "error-screen", page: "/scripts/fixtures/diagnostics.html", query: "view=error" },
  { name: "folder-resolution", page: "/scripts/fixtures/folder-resolution.html" },
  ...["normal", "stale", "refresh"].map((kind) => ({
    name: `folder-resolution-${kind}`,
    page: "/scripts/fixtures/folder-resolution.html",
    query: `case=${kind}`,
    steps: async (page) => {
      await page.getByRole("button", { name: "Search for repository" }).click();
      await page.getByRole("button", { name: "C:\\Code\\project", exact: true }).click();
      const use = page.getByRole("button", { name: "Use on this device" });
      await use.waitFor();
      if (kind === "normal") return;
      await use.click();
      await page.getByRole("alert").waitFor();
    },
  })),
  ...["", "normal", "uncertain", "reopen", "refresh"].map((kind) => ({
    name: `repository-publication${kind && `-${kind}`}`,
    page: "/scripts/fixtures/repository-publication.html",
    query: `case=${kind}`,
    steps: async (page) => {
      await page.getByRole("button", { name: "Publish to GitHub" }).click();
      const name = page.getByRole("textbox", { name: "Repository name" });
      await name.waitFor();
      if (!kind) return;
      const again = kind === "reopen";
      if (!again) await name.fill("project");
      await page
        .getByRole("button", { name: `Review ${again ? "saved " : ""}publication`, exact: true })
        .click();
      const confirm = page.getByRole("button", {
        name: again ? "Finish reviewed publication" : "Create private repository",
      });
      await confirm.waitFor();
      if (kind === "normal" || again) return;
      await confirm.click();
      await page.getByRole("status").waitFor();
      if (kind === "refresh") await page.getByRole("alert").waitFor();
    },
  })),
  ...["cancel", "stale", "restore", "empty"].map((kind) => ({
    name: `workspace-removal-${kind}`,
    page: "/scripts/fixtures/workspace-removal.html",
    query: `case=${kind}`,
    steps: async (page) => {
      if (kind !== "stale") return;
      await page.getByRole("button", { name: "Remove project", exact: true }).click();
      await page.getByRole("alert").waitFor();
    },
  })),
  // Installing an agent: what it will run, the installer at work, and each way it ends.
  ...["", "running", "ready", "undetected", "failed"].map((kind) => ({
    name: `setup-actions${kind && `-${kind}`}`,
    page: "/setup-actions.html",
    query: ["ready", "undetected", "failed"].includes(kind) ? `ends=${kind}` : "",
    steps: async (page) => {
      await page.getByRole("button", { name: "Review installation" }).click();
      const start = page.getByRole("button", { name: "Start installation" });
      await start.waitFor();
      if (!kind) return;
      await start.click();
      await page
        .locator(kind === "running" ? ".terminal-sheet .xterm" : ".terminal-sheet[data-outcome]")
        .waitFor();
    },
  })),
  { name: "sidebar-footer", page: "/scripts/fixtures/sidebar-footer.html", query: "remote=on" },
];

/** Where a surface stands on a preview server, in Ghost Light or Ghost Dark. */
export const address = (origin, { page = "/", query }, theme) =>
  `${origin}${page}?${[query, `theme=${theme}`].filter(Boolean).join("&")}`;

/**
 * Waits until the app has drawn something, in its root or, a dialog alone, beside it. A page that
 * does not take the look its address names would be looked at in the wrong one, so that is a fault.
 */
export const shown = async (page, theme) => {
  await page.waitForFunction(() => document.querySelector("#root > *, dialog[open]"));
  const look = await page.evaluate(() => document.documentElement.dataset.theme);
  if (look !== theme) throw new Error(`asked for in ${theme}, and stands in ${look ?? "none"}`);
};

/**
 * Sheets fade in and controls settle their colours: wait for every finite animation, but never for
 * long, since a surface that keeps one running is still worth a look.
 */
export const settle = async (page) => {
  await page.evaluate(() => document.fonts.ready);
  await settled(page, { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(250);
};
