import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { factsOf, heardOf, run } from "./omp-contract.mjs";

const said = (text) => [{ type: "content", content: { type: "text", text } }];

test("what the model hears is one line", () => {
  assert.equal(
    heardOf({ content: said('User answers:\n{\n  "db": "my"\n}') }),
    'User answers: { "db": "my" }',
  );
  // A command's row holds its terminal.
  const terminal = [{ type: "terminal", terminalId: "t" }];
  const rawOutput = { content: [{ type: "text", text: "Plan approved.\n" }] };
  assert.equal(heardOf({ content: terminal, rawOutput }), "Plan approved.");
  assert.equal(heardOf({ rawOutput }), "Plan approved.");
  // Of a command that took a second or more it says how long: a slow machine is no change.
  const slow = { content: [{ type: "text", text: "Plan approved.\n\n[took 1.54s]" }] };
  assert.equal(heardOf({ rawOutput: slow }), "Plan approved.");
  assert.equal(heardOf({}), "");
});

test("a request is a fact word for word, and so is what became of each answer to it", () => {
  const update = (sessionUpdate, more) => ({
    d: "in",
    msg: {
      method: "session/update",
      params: { sessionId: "s", update: { sessionUpdate, ...more } },
    },
  });
  const params = {
    mode: "form",
    sessionId: "s",
    message: "Which?",
    requestedSchema: { type: "object" },
  };
  const one = { name: "a choice", params, mode: "default" };
  const facts = factsOf({
    records: [
      { d: "out", msg: { id: 1, method: "session/new" } },
      { d: "in", msg: { id: 1, result: { sessionId: "s", configOptions: [] } } },
      update("available_commands_update", { availableCommands: [{ name: "today" }] }),
      update("tool_call", {}),
      update("tool_call", {}),
    ],
    stops: { text: "end_turn", tool: null },
    wrote: true,
    asked: [
      {
        ...one,
        answer: { action: "accept", content: { db: "my" } },
        heard: "my",
        stop: "end_turn",
      },
      { ...one, answer: { action: "cancel" }, heard: "cancelled", stop: "cancelled" },
      // One it never asked is no fact, so it is missing from what was recorded.
      { ...one, name: "a deck", params: undefined, answer: { action: "cancel" } },
    ],
  });
  assert.deepEqual(facts, [
    "after (a choice) cancel: cancelled, in the mode default",
    'after (a choice) {"db":"my"}: end_turn, in the mode default',
    'asks (a choice): {"mode":"form","message":"Which?","requestedSchema":{"type":"object"}}',
    "hears (a choice) cancel: cancelled",
    'hears (a choice) {"db":"my"}: my',
    "session/new reply: configOptions",
    "session/new reply: sessionId",
    "text turn: ends with end_turn",
    "tool turn: the file was written",
    "update: available_commands_update",
    "update: tool_call",
  ]);
});

/** A small Oh My Pi as a script: it asks one form in each turn that scripts its calls. */
function agent() {
  const file = join(mkdtempSync(join(tmpdir(), "omp-contract-test-")), "agent.mjs");
  writeFileSync(
    file,
    `import { createInterface } from "node:readline";
const say = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const update = (sessionUpdate, more) =>
  say({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate, ...more } } });
let prompt, mode = "default", asked = 0;
process.stdout.write("Welcome\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === "initialize")
    say({ id, result: { protocolVersion: 1, agentInfo: { name: "omp", version: "9.9.9" } } });
  if (method === "session/new") say({ id, result: { sessionId: "s" } });
  if (method === "session/set_config_option") {
    mode = params.value;
    say({ id, result: { configOptions: [] } });
  }
  if (method === "session/cancel") say({ id: prompt, result: { stopReason: "cancelled" } });
  if (method === "session/prompt") {
    prompt = id;
    const { text } = params.prompt[0];
    if (text.startsWith("Count")) update("agent_message_chunk", { content: { type: "text", text: "1" } });
    else if (!text.startsWith("Call these tools")) say({ id, result: { stopReason: "end_turn" } });
    else {
      asked += 1;
      say({ id: "form-" + asked, method: "elicitation/create", params: { sessionId: "s", message: mode } });
    }
  }
  if (method === undefined) {
    if (result?.content?.value?.startsWith("Approve")) update("current_mode_update", { currentModeId: "default" });
    update("tool_call_update", { status: "completed", content: [
      { type: "content", content: { type: "text", text: "heard " + JSON.stringify(result) } } ] });
    say({ id: prompt, result: { stopReason: result?.action === "cancel" ? "cancelled" : "end_turn" } });
  }
});
`,
  );
  return [process.execPath, file];
}

test("a whole run answers each form once, stops a turn, and goes to a plan and back", async () => {
  const record = await run({ command: agent(), wait: 10_000 });
  assert.deepEqual(record.stops, { text: "end_turn", tool: "end_turn", stopped: "cancelled" });
  assert.equal(record.wrote, false);
  assert.deepEqual(
    record.asked.map(({ name, params, stop, mode }) =>
      [name, params.message, stop, mode].join(", "),
    ),
    [
      "a choice, default, end_turn, default",
      "a choice, default, end_turn, default",
      "a choice, default, cancelled, default",
      "several kinds, default, end_turn, default",
      "several kinds, default, end_turn, default",
      "a deck, default, end_turn, default",
      "a deck, default, end_turn, default",
      // It plans on until the plan is approved.
      "a plan, plan, end_turn, plan",
      "a plan, plan, end_turn, default",
    ],
  );
  assert.equal(record.asked[1].heard, 'heard {"action":"accept","content":{"db__other":"SQLite"}}');
});

test("a program that does not start answers nothing, at once", async () => {
  const record = await run({ command: [join(tmpdir(), "no-such-omp")], wait: 10_000 });
  assert.deepEqual([record.asked, record.stops, record.wrote], [[], {}, false]);
  assert.deepEqual(factsOf(record), []);
});
