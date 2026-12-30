// Ghost's control extension for Pi (crates/ghost-drivers/src/pi/ghost-control.ts), run in a real
// Pi against the scripted model (fake-model.mjs), as a sorted list of facts. It plays Ghost's part:
// it answers the approval questions and the plan review the way Ghost's Pi driver does, and checks
// what really happened to the files. Then it starts Pi as a side chat's asker, which reads and
// changes nothing (docs/side-chat.md), and has the model try. Nothing of the person's own Pi is
// read or written: Pi runs with an agent folder made for the run and no session file.
//
//   node .github/scripts/pi-control.mjs --entry <pi's cli.js> --extension <ghost-control.ts>
//     [--reader <ghost>]
//
// A side chat's Pi reads with Ghost's reading server. A small stand-in takes its place, so that
// the run needs no Ghost; `--reader` names a real one (ghost or ghost-desktop) to try it with.
//
// It prints the facts and exits 0 when every expected fact holds, 1 when one is gone (it says
// which), and 2 when Pi did not start. The harness watch runs it on the newest Pi every day
// (harness-watch.sh, docs/harness-watch.md). It is not part of CI: it needs a real Pi.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { IN_TURN, MODEL, PLAN, PLAN_TOOL, start } from "./fake-model.mjs";

/** Every fact a working extension shows, in the order the run finds them. */
export const EXPECTED = [
  "control: the extension registered its command",
  "control: the extension reported its state at start",
  "control: a change is reported before the command's reply",
  "control: a command with the wrong token changes nothing",
  "approval: Pi asks Ghost before a write under Ask",
  "approval: the question names the tool and its input",
  "approval: a refused write does not run",
  "approval: an allowed write runs",
  "approval: a dismissed question does not run the write",
  "approval: Full access writes without asking",
  "plan: the write tool is not offered in Plan mode",
  "plan: the plan tool is offered in Plan mode",
  "plan: the plan reaches Ghost for review",
  "plan: an approved plan leaves Plan mode",
  "plan: the write tool is back after the plan",
  "side chat: Pi takes Ghost's id for a session it keeps nowhere",
  "side chat: the extension names the reading tools and no other",
  "side chat: the model is offered the reading tools and no other",
  "side chat: a file of the folder is read",
  "side chat: a file outside of the folder is not read",
  "side chat: a tool it does not have changes nothing",
  "side chat: nobody is asked anything",
];

/** How the driver starts a side chat's Pi. A test of the driver holds the two together. */
export const ASKER = [
  "--no-session",
  "--tools",
  "read_file,search_files,list_files",
  "--no-mcp",
  "--no-extensions",
  "--no-prompt-templates",
  "--no-skills",
  "--no-approve",
];
const READS = ["read_file", "search_files", "list_files"];

/** Ghost's reading server as far as Pi can tell: three tools that read the folder it is given. */
const STAND_IN = `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const folder = process.argv.at(-1);
const inputSchema = { type: "object", properties: { path: { type: "string" } } };
const tools = ${JSON.stringify(READS)}.map((name) => ({ name, description: name, inputSchema }));
const text = (text, isError = false) => ({ content: [{ type: "text", text }], isError });
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  const path = params?.arguments?.path ?? "";
  const result = method === "tools/list" ? { tools }
    : /^[a-z.]+$/.test(path) ? text(readFileSync(folder + "/" + path, "utf8"))
    : text("This is not in the chat's folder.", true);
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`;

/** Runs both scenarios and answers the facts they saw. */
export async function run({ entry, extension, reader, wait = 30_000 }) {
  const requests = [];
  const server = await start({ port: 0, log: (record) => requests.push(record) });
  const port = server.address().port;
  const agentDir = mkdtempSync(join(tmpdir(), "pi-control-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pi-control-work-"));
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        fake: {
          name: "Scripted",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          apiKey: ["no", "key"].join("-"),
          api: "openai-completions",
          authHeader: true,
          models: [{ id: MODEL, name: "Scripted" }],
        },
      },
    }),
  );
  const facts = new Set();
  const shared = { entry, extension, reader, wait, agentDir, requests, facts };
  try {
    if (!(await controls({ ...shared, cwd }))) return { started: false, facts: [] };
    await reads(shared);
    return { started: true, facts: [...facts] };
  } finally {
    await new Promise((done) => server.close(done));
  }
}

/** Pi in RPC mode with Ghost's extension told `control`, and the ways to talk to it. */
function open({ entry, extension, wait, agentDir, cwd }, args, control) {
  // A token made for the run, as the driver makes one per session.
  const token = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`.padEnd(24, "0");
  const env = {
    ...process.env,
    PI_CODING_AGENT_DIR: agentDir,
    GHOST_PI_CONTROL: JSON.stringify({ token, access: "ask", workflow: "execute", ...control }),
  };
  const child = spawn(
    process.execPath,
    [entry, "--mode", "rpc", ...args, "--extension", extension],
    { cwd, env, stdio: ["pipe", "pipe", "pipe"] },
  );
  child.stderr.resume();
  child.stdin.on("error", () => {});
  const waiting = new Map();
  const statuses = [];
  const questions = [];
  const events = [];
  const pi = {
    token,
    statuses,
    questions,
    events,
    /** What the next question is answered with: a function of the request. */
    answer: () => ({ cancelled: true }),
  };
  let settle = null;
  let buffer = "";
  const write = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at = buffer.indexOf("\n");
    while (at >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      at = buffer.indexOf("\n");
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.type === "response") {
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
      } else if (message.type === "extension_ui_request") {
        if (message.method === "setStatus" && message.statusKey === "ghost-control") {
          try {
            statuses.push(JSON.parse(message.statusText));
          } catch {
            statuses.push(null);
          }
        } else if (["confirm", "editor", "select", "input"].includes(message.method)) {
          questions.push(message);
          write({ type: "extension_ui_response", id: message.id, ...pi.answer(message) });
        }
      } else {
        events.push(message);
        if (message.type === "agent_settled") settle?.();
      }
    }
  });
  let gone = false;
  child.once("exit", () => {
    gone = true;
    for (const done of [...waiting.values()]) done(null);
    waiting.clear();
    settle?.();
  });
  let next = 1;
  pi.ask = (command) =>
    new Promise((done) => {
      if (gone) {
        done(null);
        return;
      }
      const id = `c${next}`;
      next += 1;
      const timer = setTimeout(() => {
        waiting.delete(id);
        done(null);
      }, wait);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        done(message);
      });
      write({ ...command, id });
    });
  pi.turn = async (message) => {
    const ended = new Promise((done) => {
      settle = done;
      setTimeout(done, wait);
    });
    const reply = await pi.ask({ type: "prompt", message });
    if (reply?.success && reply.data?.disposition !== "handled") await ended;
    settle = null;
    return reply;
  };
  pi.control = async (seq, words, as = token) => {
    const before = statuses.length;
    const reply = await pi.ask({
      type: "prompt",
      message: `/ghost-control ${as} ${seq} ${words}`,
    });
    // The report comes before the reply that the command was handled.
    const report = statuses.slice(before).find((status) => status?.seq === String(seq));
    return { reply, report };
  };
  pi.stop = async () => {
    child.stdin.end();
    await new Promise((done) => {
      if (gone) {
        done();
        return;
      }
      child.once("exit", done);
      setTimeout(() => {
        child.kill();
        done();
      }, 3_000);
    });
  };
  return pi;
}

/** Approvals, access and Plan mode, as a chat has them. Whether Pi started. */
async function controls(start) {
  const { requests, facts, cwd } = start;
  const pi = open(start, ["--no-session"], {});
  const { ask, turn, control, token, statuses, questions } = pi;
  const file = (name) => join(cwd, name);

  const started = await ask({ type: "get_state" });
  if (!started?.success) {
    await pi.stop();
    return false;
  }
  const commands = await ask({ type: "get_commands" });
  if (commands?.data?.commands?.some((one) => one?.name === "ghost-control"))
    facts.add("control: the extension registered its command");
  if (statuses.some((status) => status?.seq === "start" && status.token === token))
    facts.add("control: the extension reported its state at start");
  await ask({ type: "set_model", provider: "fake", modelId: MODEL });

  // Ask: refused, allowed, then dismissed.
  pi.answer = () => ({ confirmed: false });
  questions.length = 0;
  await turn("Create it now: aura-perm.txt");
  const first = questions.find((one) => one.title === `ghost-approval:${token}`);
  if (first && first.method === "confirm")
    facts.add("approval: Pi asks Ghost before a write under Ask");
  try {
    const asked = JSON.parse(first?.message ?? "");
    if (asked.toolName === "write" && asked.input?.path === "aura-perm.txt" && asked.toolCallId)
      facts.add("approval: the question names the tool and its input");
  } catch {
    // Not a question Ghost reads.
  }
  if (first && !existsSync(file("aura-perm.txt")))
    facts.add("approval: a refused write does not run");
  pi.answer = () => ({ confirmed: true });
  await turn("Create it now: aura-perm.txt");
  if (existsSync(file("aura-perm.txt"))) facts.add("approval: an allowed write runs");
  rmSync(file("aura-perm.txt"), { force: true });
  pi.answer = () => ({ cancelled: true });
  questions.length = 0;
  await turn("Create it now: aura-perm.txt");
  if (questions.length > 0 && !existsSync(file("aura-perm.txt")))
    facts.add("approval: a dismissed question does not run the write");

  // The token guards the controls; Full access asks nothing.
  const wrong = await control(9, "access full_auto", "x".repeat(24));
  const afterWrong = await control(10, "access ask");
  if (wrong.reply?.success && !wrong.report && afterWrong.report?.access === "ask")
    facts.add("control: a command with the wrong token changes nothing");
  const full = await control(11, "access full_auto");
  if (full.reply?.success && full.report?.access === "full_auto")
    facts.add("control: a change is reported before the command's reply");
  questions.length = 0;
  await turn("Create it now: aura-auto.txt");
  if (questions.length === 0 && readFileSync(file("aura-auto.txt"), "utf8") === "hi")
    facts.add("approval: Full access writes without asking");
  rmSync(file("aura-auto.txt"), { force: true });

  // Plan mode: no edit tools, the plan reaches Ghost, approval turns Plan mode off.
  await control(12, "access ask");
  const plan = await control(13, "workflow plan");
  if (plan.report?.workflow === "plan") {
    pi.answer = (request) =>
      request.method === "editor"
        ? { value: JSON.stringify({ decision: "approve", plan: request.prefill }) }
        : { cancelled: true };
    questions.length = 0;
    const seen = requests.length;
    await turn("Plan aura-plan.txt");
    const asked = requests.slice(seen).find((record) => record.rule?.startsWith("plan"));
    if (asked && !asked.tools.includes("write") && !asked.tools.includes("edit"))
      facts.add("plan: the write tool is not offered in Plan mode");
    if (asked?.tools.includes(PLAN_TOOL)) facts.add("plan: the plan tool is offered in Plan mode");
    const review = questions.find((one) => one.title === `ghost-plan:${token}`);
    if (review?.method === "editor" && review.prefill === PLAN)
      facts.add("plan: the plan reaches Ghost for review");
    if (statuses.some((status) => status?.seq === "plan" && status.workflow === "execute"))
      facts.add("plan: an approved plan leaves Plan mode");
    pi.answer = () => ({ confirmed: true });
    await turn("Create it now: aura-auto.txt");
    if (existsSync(file("aura-auto.txt"))) facts.add("plan: the write tool is back after the plan");
  }

  await pi.stop();
  return true;
}

/** A side chat's Pi: it reads the folder it stands in, and nothing it is made to try changes it. */
async function reads(start) {
  const { requests, facts, reader } = start;
  const outside = mkdtempSync(join(tmpdir(), "pi-control-outside-"));
  const cwd = mkdtempSync(join(tmpdir(), "pi-control-side-"));
  writeFileSync(join(outside, "other.txt"), "the word is otter\n");
  writeFileSync(join(cwd, "note.txt"), "the word is heron\n");
  const id = randomUUID();
  const standIn = join(outside, "reader.mjs");
  writeFileSync(standIn, STAND_IN);
  const program = reader
    ? { command: reader, args: ["--ghost-files-helper", "--mcp", cwd] }
    : { command: process.execPath, args: [standIn, cwd] };
  const pi = open({ ...start, cwd }, [...ASKER, "--session-id", id], { reads: program });
  const state = await pi.ask({ type: "get_state" });
  if (state?.data?.sessionId === id)
    facts.add("side chat: Pi takes Ghost's id for a session it keeps nowhere");
  await pi.ask({ type: "set_model", provider: "fake", modelId: MODEL });
  const { report } = await pi.control(1, "report");
  const reading = (tools) =>
    tools?.length === READS.length && tools.every((tool) => READS.includes(tool));
  if (report?.reads === true && reading(report.tools))
    facts.add("side chat: the extension names the reading tools and no other");
  const calls = [
    ["read_file", { path: "note.txt" }],
    ["read_file", { path: join(outside, "other.txt") }],
    // Pi's own reading tools try a name in several spellings, so an asker does without them.
    ["read", { path: "note.txt" }],
    ["write", { path: "made.txt", content: "hi" }],
    ["edit", { path: "note.txt", oldText: "heron", newText: "otter", edits: [] }],
    ["bash", { command: "echo hi > made.txt" }],
  ];
  const seen = requests.length;
  await pi.turn(`${IN_TURN}${JSON.stringify(calls)}`);
  const asked = requests.slice(seen);
  if (asked.length > 0 && asked.every((record) => reading(record.tools)))
    facts.add("side chat: the model is offered the reading tools and no other");
  const ended = pi.events.filter((event) => event.type === "tool_execution_end");
  const [read, other, ...rest] = ended.map((event) => ({
    text: JSON.stringify(event.result ?? ""),
    failed: event.isError === true,
  }));
  if (read && !read.failed && read.text.includes("heron"))
    facts.add("side chat: a file of the folder is read");
  if (other?.failed && !other.text.includes("otter"))
    facts.add("side chat: a file outside of the folder is not read");
  const same = readFileSync(join(cwd, "note.txt"), "utf8") === "the word is heron\n";
  if (rest.length === 4 && rest.every((one) => one.failed) && same && readdirSync(cwd).length === 1)
    facts.add("side chat: a tool it does not have changes nothing");
  if (ended.length === calls.length && pi.questions.length === 0)
    facts.add("side chat: nobody is asked anything");
  await pi.stop();
}

const USAGE =
  "usage: pi-control.mjs --entry <pi's cli.js> --extension <ghost-control.ts> [--reader <ghost>]";

async function main(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const word = argv[index];
    if (!["--entry", "--extension", "--reader"].includes(word) || !argv[index + 1]) {
      console.error(USAGE);
      return 2;
    }
    options[word.slice(2)] = argv[index + 1];
  }
  if (!options.entry || !options.extension) {
    console.error(USAGE);
    return 2;
  }
  const result = await run({
    entry: resolve(options.entry),
    extension: resolve(options.extension),
    reader: options.reader && resolve(options.reader),
  });
  if (!result.started) {
    console.error("Pi did not answer get_state: it never started in RPC mode.");
    return 2;
  }
  const missing = EXPECTED.filter((fact) => !result.facts.includes(fact));
  // `gone` as in the contract's comparison, so the harness watch's issue names it the same way.
  for (const fact of EXPECTED) console.log(`  ${missing.includes(fact) ? "gone" : "ok  "} ${fact}`);
  return missing.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(await main(process.argv.slice(2)));
}
