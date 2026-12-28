// What Oh My Pi does over ACP, as a sorted list of facts, taken from a real run that costs nothing:
// Oh My Pi is pointed at the scripted model (fake-model.mjs) as a provider of its own and opened as
// Ghost's driver opens it (crates/ghost-drivers/src/acp). It answers a turn, writes a file, is
// stopped, asks a form of each kind its `ask` tool makes, and has a plan refined and approved. The
// harness watch (.github/workflows/harness-watch.yml, docs/harness-watch.md) compares today's facts
// with the committed ones.
//
// Its forms matter most: Ghost refuses what it cannot show whole, so what Oh My Pi asks is a fact
// word for word, and so is what its model hears of every answer that Ghost's driver gives. The
// driver's tests read the same contract (acp/callbacks_tests.rs): they show what it asks and make
// the answers sent here.
//
//   node .github/scripts/omp-contract.mjs --program <omp> [--against <file>] [--write <file>]
//        [--log <file>]
//
// It prints the facts. `--against` compares them with a committed contract: exit 0 when equal, 1
// with "gone" and "new" lines when not. `--write` saves the contract, `--log` every message that
// went either way and what the model was sent. Exit 2: Oh My Pi did not open a session.
//
// It runs with an agent folder of its own (PI_CODING_AGENT_DIR), so nothing of the person's is read
// or written, and the only endpoint it is given is on this computer.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { factsOf as advertised, compare } from "./acp-contract.mjs";
import { IN_TURN, MODEL, start } from "./fake-model.mjs";

const accept = (content) => ({ action: "accept", content });

const DATABASE =
  '<fieldset><legend>Which database?</legend><label><input type="radio" name="db" value="pg" required checked> Postgres</label><label><input type="radio" name="db" value="my" required> MySQL</label></fieldset>';
const PROJECT = [
  "<p>A few things I cannot guess.</p>",
  '<label>Project name <input name="name" placeholder="orbit" minlength="2" maxlength="20" required></label>',
  '<label>How many workers? <input type="number" name="workers" min="1" max="8" value="2"></label>',
  '<fieldset><legend>Which places?</legend><label><input type="checkbox" name="places" value="home" checked> Home</label><label><input type="checkbox" name="places" value="shop"> Shop</label></fieldset>',
  '<label><input type="checkbox" name="tests" value="yes"> Write tests too</label>',
  '<label>Region <select name="region"><option value="eu">Ireland</option><option value="us" selected>Ohio</option></select></label>',
  '<label>Anything else? <textarea name="notes">Keep it small.\nThanks.</textarea></label>',
].join("");
const DECK =
  '<booldeck><card name="keep"><p>Keep the old table?</p><p>It has 12 rows.</p></card><card name="ship"><p>Ship on Friday?</p></card></booldeck>';

/** What the scripted model has it ask, and what is answered: one turn for each answer. */
const ASKED = [
  {
    name: "a choice",
    calls: [["ask", `<form>${DATABASE}</form>`]],
    answers: [accept({ db: "my" }), accept({ db__other: "SQLite" }), { action: "cancel" }],
  },
  {
    name: "several kinds",
    calls: [["ask", `<form>${PROJECT}</form>`]],
    answers: [
      accept({
        name: "orbit",
        workers: 3,
        places: ["shop"],
        places__other: "Garage",
        tests: true,
        region: "eu",
        notes: "Keep it small.\nThanks.",
      }),
      // Everything it takes out again: a checkbox says so, the rest is left out.
      accept({ name: "orbit", tests: false }),
    ],
  },
  {
    name: "a deck",
    calls: [["ask", `<form>${DECK}</form>`]],
    answers: [accept({ keep: true, ship: false }), accept({})],
  },
  {
    name: "a plan",
    mode: "plan",
    calls: [
      ["write", "local://pacer-plan.md", "# Pacer\n\n1. Give every surface one clock."],
      ["propose", "pacer"],
    ],
    answers: [accept({ value: "Refine plan" }), accept({ value: "Approve and execute" })],
  },
];

/**
 * What its model hears: a result's text on one line. A command's is only in its raw output, and says
 * how long it took when that was a second or more, which is the machine's doing and no fact.
 */
export function heardOf(update) {
  const texts = (list, textOf) => (Array.isArray(list) ? list.map(textOf).filter(Boolean) : []);
  const shown = texts(update?.content, (part) => part?.content?.text);
  const heard = shown.length > 0 ? shown : texts(update?.rawOutput?.content, (part) => part?.text);
  return heard
    .join("\n")
    .replace(/\[took [\d.]+s\]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * The facts of one run. `record` holds `records` (every message in the shape of a protocol log),
 * `asked` (each answered request: `name`, `params`, `answer`, `heard`, `stop`, `mode`) and what the
 * run observed (`stops`, `wrote`).
 */
export function factsOf(record) {
  const facts = new Set(
    // Its slash commands come and go with its releases, and Ghost only lists them.
    advertised(record.records).facts.filter((fact) => !fact.startsWith("command: ")),
  );
  for (const { d, msg } of record.records) {
    const kind =
      d === "in" && msg?.method === "session/update" && msg.params?.update?.sessionUpdate;
    if (kind) facts.add(`update: ${kind}`);
  }
  for (const [label, reason] of Object.entries(record.stops ?? {}))
    if (reason) facts.add(`${label} turn: ends with ${reason}`);
  if (record.wrote) facts.add("tool turn: the file was written");
  for (const { name, params, answer, heard, stop, mode } of record.asked ?? []) {
    if (!params) continue;
    const { sessionId: _, ...asks } = params;
    facts.add(`asks (${name}): ${JSON.stringify(asks)}`);
    const said = answer.content ? JSON.stringify(answer.content) : answer.action;
    facts.add(`hears (${name}) ${said}: ${heard}`);
    facts.add(`after (${name}) ${said}: ${stop}, in the mode ${mode}`);
  }
  return [...facts].sort();
}

/** Runs Oh My Pi against the scripted model and answers the record `factsOf` reads. */
export async function run({ command: [program, ...args], wait = 60_000 }) {
  const records = [];
  const server = await start({ log: (sent) => records.push({ d: "model", msg: sent }) });
  const agentDir = mkdtempSync(join(tmpdir(), "omp-contract-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "omp-contract-work-"));
  // A provider of its own: the scripted endpoint. The key is a placeholder made here.
  const provider = {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: ["no", "key"].join("-"),
    api: "openai-completions",
    models: [{ id: MODEL, name: "Scripted", contextWindow: 200_000, maxTokens: 8_000 }],
  };
  // JSON is YAML too.
  writeFileSync(join(agentDir, "models.yml"), JSON.stringify({ providers: { fake: provider } }));
  const child = spawn(program, args, {
    cwd,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  child.stdin.on("error", () => {});
  const waiting = new Map();
  let gone = false;
  const ended = new Promise((done) => {
    const finish = () => {
      gone = true;
      for (const settle of [...waiting.values()]) settle(null);
      done();
    };
    child.once("error", finish);
    child.once("exit", finish);
  });
  const say = (message) => {
    records.push({ d: "out", msg: message });
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  let next = 1;
  const ask = (method, params) =>
    new Promise((done) => {
      if (gone) {
        done(null);
        return;
      }
      const id = next;
      next += 1;
      const settle = (message) => {
        clearTimeout(timer);
        waiting.delete(id);
        done(message);
      };
      const timer = setTimeout(() => settle(null), wait);
      waiting.set(id, settle);
      say({ jsonrpc: "2.0", id, method, params });
    });

  // What the turn that runs has seen: the request it was asked, its last result, the mode it is in.
  let turn = {};
  let mode = "default";
  const heardFrom = (message) => {
    const update = message.method === "session/update" ? message.params?.update : null;
    if (update?.sessionUpdate === "current_mode_update") mode = update.currentModeId;
    if (update?.sessionUpdate === "agent_message_chunk") turn.began?.();
    if (update?.sessionUpdate === "tool_call_update" && /^(completed|failed)$/u.test(update.status))
      turn.heard = heardOf(update);
    if (message.method === undefined || message.id === undefined) return;
    if (message.method === "elicitation/create" && turn.answer) {
      turn.params = message.params;
      say({ jsonrpc: "2.0", id: message.id, result: turn.answer });
    } else {
      const error = { code: -32601, message: "Method not found" };
      say({ jsonrpc: "2.0", id: message.id, error });
    }
  };
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        // Not protocol.
        continue;
      }
      records.push({ d: "in", msg: message });
      if (message.method === undefined) waiting.get(message.id)?.(message);
      else heardFrom(message);
    }
  });

  await ask("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: { notices: {}, configOptions: { boolean: {} } },
      auth: { terminal: true },
      _meta: { terminal_output: true },
      elicitation: { form: {} },
    },
    clientInfo: { name: "ghost", title: "Ghost ADE", version: "1" },
  });
  const session = await ask("session/new", { cwd, mcpServers: [] });
  const sessionId = session?.result?.sessionId;
  const prompt = async (text, seen = {}) => {
    turn = seen;
    const reply = await ask("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    return reply?.result?.stopReason ?? null;
  };
  const stops = {};
  const asked = [];
  if (sessionId) {
    stops.text = await prompt("Reply with exactly: ok");
    stops.tool = await prompt("Create it now: aura-auto.txt");
    // Stopped as soon as it has begun to answer.
    const began = () => {
      turn.began = undefined;
      say({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    };
    stops.stopped = await prompt("Count from 1 to 300", { began });
    for (const { name, calls, answers, mode: wanted } of ASKED) {
      for (const answer of answers) {
        if (wanted && mode !== wanted) {
          const chosen = { sessionId, configId: "mode", value: wanted };
          if ((await ask("session/set_config_option", chosen))?.result) mode = wanted;
        }
        const seen = { answer };
        const stop = await prompt(`${IN_TURN}${JSON.stringify(calls)}`, seen);
        asked.push({ name, answer, params: seen.params, heard: seen.heard ?? "", stop, mode });
      }
    }
  }
  const written = join(cwd, "aura-auto.txt");
  const wrote = existsSync(written) && readFileSync(written, "utf8") === "hi";
  child.kill();
  await Promise.race([ended, new Promise((done) => setTimeout(done, 3_000))]);
  await new Promise((done) => server.close(done));
  return { records, stops, asked, wrote };
}

async function main(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const word = argv[index];
    if (!["--program", "--against", "--write", "--log"].includes(word) || !argv[index + 1]) {
      options.program = null;
      break;
    }
    options[word.slice(2)] = argv[index + 1];
  }
  if (!options.program) {
    console.error(
      "usage: omp-contract.mjs --program <omp> [--against <file>] [--write <file>] [--log <file>]",
    );
    return 2;
  }
  // It runs in a folder of its own, so the path is made whole first.
  const record = await run({ command: [resolve(options.program), "acp"] });
  if (options.log)
    writeFileSync(options.log, record.records.map((one) => `${JSON.stringify(one)}\n`).join(""));
  const recordedWith = advertised(record.records).version;
  const contract = { agent: "omp", recordedWith, facts: factsOf(record) };
  if (!contract.facts.some((fact) => fact.startsWith("session/new reply: "))) {
    console.error("Oh My Pi did not open a session.");
    return 2;
  }
  console.log(`omp ${recordedWith ?? ""}: ${contract.facts.length} facts`);
  for (const fact of contract.facts) console.log(`  ${fact}`);
  if (options.write) writeFileSync(options.write, `${JSON.stringify(contract, null, 2)}\n`);
  if (!options.against) return 0;
  const base = JSON.parse(readFileSync(options.against, "utf8"));
  const { gone, added } = compare(base, contract);
  const recorded = `${options.against} (recorded with ${base.recordedWith ?? "an unknown version"})`;
  if (gone.length === 0 && added.length === 0) {
    console.log(`Same as ${recorded}.`);
    return 0;
  }
  console.log(`Differs from ${recorded}:`);
  for (const fact of gone) console.log(`  gone  ${fact}`);
  for (const fact of added) console.log(`  new   ${fact}`);
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(await main(process.argv.slice(2)));
}
