/**
 * Every browser check there is, and the one way to run them: at a desk, on CI's machines and on the
 * Macs at night.
 *
 *   pnpm --filter @ghost/desktop checks                      all of them, in every engine
 *   pnpm --filter @ghost/desktop checks tour settings-1:webkit "layout-*"
 *   pnpm --filter @ghost/desktop checks --shard 3/8          what the third of eight machines runs
 *   pnpm --filter @ghost/desktop checks --shard 3/8 --list   the same, only told
 *
 *   --engines chromium,webkit   in these engines only
 *   --on linux|mac              what CI's full run gives to that system (CHECKS says which)
 *   --lanes n                   so many at once, each lane with a preview server of its own
 *   --tries n                   so many tries before a check has failed (2 on CI, 1 at a desk)
 *   --needs                     prints the engines the checks asked for need, for install-browsers.sh
 *   --learn <folder>            sets browser-checks.json by the results found in there
 *
 * A machine takes its share by the seconds in browser-checks.json, so all of them end at about the
 * same time however the checks change: nothing in a workflow names a check. A new check needs one
 * line in CHECKS; until its seconds are known it counts as a minute.
 *
 * What passes takes one line. What fails shows its whole log, and its first error stands on the
 * run's page. A check that failed and then passed is told as flaky, with the error it had: that is a
 * fault to cure, in the check or in the app, never noise (docs/verification.md). Logs, results and
 * the pictures of what failed go to target/browser-checks.
 */
import { spawn } from "node:child_process";
import { appendFile, cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { previewServer } from "./preview-server.mjs";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const web = resolve(app, "../web");
const target = resolve(app, "../../target");
const table = resolve(app, "scripts/browser-checks.json");

/** The app runs in Chromium on Windows and in WebKit on a Mac and on Linux; a site, in Firefox too. */
const APP = ["chromium", "webkit"];
const SITE = ["chromium", "webkit", "firefox"];

/** A check of the app: `scripts/check-<name>.mjs`, which reads its engine from CHECK_ENGINES. */
const check = (name, { id = name, args = [], mac = false, engines = APP } = {}) => ({
  id,
  engines,
  mac,
  cwd: app,
  command: () => [`scripts/check-${name}.mjs`, ...args],
});
/** The same check in parts, each about as long as the others. */
const parts = (name, count, rest) =>
  Array.from({ length: count }, (_, at) =>
    check(name, { ...rest, id: `${name}-${at + 1}`, args: ["--part", String(at + 1)] }),
  );
/** A check of the site: its own script, which takes the engine as a word. */
const site = (id, script, { half = [], ...rest } = {}) => ({
  id,
  engines: SITE,
  mac: false,
  cwd: web,
  command: (engine) => [`tests/${script}`, engine, ...half],
  ...rest,
});

/**
 * `mac` marks what CI's full run looks at on a Mac when the engine is WebKit: chats, whose scrolling
 * and keys go by the system, and the site, which has to be right in Safari. GitHub gives an account
 * five Macs at once, each a third as fast as its Linux, so the rest of WebKit runs on Linux there and
 * on Macs once a night (.github/workflows/nightly-mac.yml).
 */
export const CHECKS = [
  ...parts("chat", 3, { mac: true }),
  // 1 the pages, 2 Appearance and both looks, 3 Remote access and Software Factory.
  ...parts("settings", 3),
  ...["light", "dark"].flatMap((theme) =>
    ["1440x900", "960x640"].map((size) =>
      check("layout", {
        id: `layout-${theme}-${size}`,
        args: ["--themes", theme, "--sizes", size, "--focus-steps", "120"],
      }),
    ),
  ),
  // What every surface paints, in Chromium: the engines go by the same sheet. Where the glyph of a
  // round button stands, in both.
  ...parts("look", 3),
  check("accounts"),
  check("agent-installations"),
  check("agent-updates"),
  check("app-update"),
  check("quit"),
  check("bot-card"),
  check("browser"),
  check("calm"),
  check("canvas"),
  check("automations"),
  check("chat-auth"),
  check("composer-follow"),
  check("computers"),
  check("customization"),
  check("dashboard"),
  check("delete-data"),
  check("device"),
  check("dictation"),
  check("dictation-larger"),
  check("factory"),
  check("folder-resolution"),
  check("game"),
  check("goes-on"),
  check("header-labels"),
  check("images"),
  check("instructions"),
  check("long-names"),
  check("new-chat-selection"),
  check("no-folder"),
  check("local-tools"),
  check("new-chat-worktree"),
  check("opening"),
  check("panes"),
  check("plan"),
  check("plugin-library"),
  check("project"),
  check("project-checks"),
  check("project-memory"),
  check("read-aloud"),
  check("repository-publication"),
  check("saved-prompts"),
  check("quick"),
  check("extensions"),
  check("set-aside"),
  check("rules"),
  check("side-chat"),
  check("beside"),
  check("several"),
  check("pulls"),
  check("repos"),
  check("setup"),
  check("setup-actions"),
  check("sidebar-footer"),
  check("speed"),
  check("terminal-chat", { mac: true }),
  check("terminal-panel"),
  check("tour"),
  check("turn"),
  check("web-game"),
  check("whats-new"),
  check("workspace-removal"),
  site("site-looks", "browser.mjs", { half: ["looks"], built: true, mac: true }),
  site("site-moves", "browser.mjs", { half: ["moves"], built: true, mac: true }),
  site("paired-page", "remote-ui.mjs"),
  site("installed-page", "remote-app.mjs", { built: true }),
];

/** What a machine spends on an engine before its first check in it: the download and its libraries. */
const INSTALL = 25;
/** What a check counts as until its seconds are known. */
const UNKNOWN = 60;
/** GitHub's Intel Macs take about this many times as long as its Linux. */
const MAC = 3;
/** How many checks run at once on a machine of CI's: half its cores, on Linux and on a Mac. */
const LANES = 2;

/** Every check in every engine it has, as `tour:webkit`, with the seconds it takes on CI's Linux. */
export const jobsOf = (checks, seconds = {}) =>
  checks.flatMap((check) =>
    check.engines.map((engine) => {
      const key = `${check.id}:${engine}`;
      return { ...check, key, engine, seconds: seconds[key] ?? UNKNOWN };
    }),
  );

/** The jobs that were asked for: by name with or without an engine, `*` for anything, in order. */
export function choose(jobs, { names = [], engines, on } = {}) {
  let chosen = jobs;
  if (names.length > 0) {
    const found = names.map((name) => {
      const like = new RegExp(
        `^${name.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`,
      );
      const some = jobs.filter((job) => like.test(job.id) || like.test(job.key));
      if (some.length === 0)
        throw new Error(`There is no browser check ${name}. --list tells them`);
      return some;
    });
    chosen = [...new Set(found.flat())];
  }
  if (engines) {
    const known = new Set(jobs.map((job) => job.engine));
    for (const engine of engines)
      if (!known.has(engine)) throw new Error(`There is no engine ${engine}`);
    chosen = chosen.filter((job) => engines.includes(job.engine));
  }
  if (on !== undefined && on !== "linux" && on !== "mac")
    throw new Error(`--on is linux or mac, not ${on}`);
  const onMac = (job) => job.mac && job.engine === "webkit";
  return on ? chosen.filter((job) => onMac(job) === (on === "mac")) : chosen;
}

/**
 * The jobs over so many machines: the longest first, each to the machine that would be done with it
 * soonest, as it runs LANES of them at once. An engine a machine does not have yet costs it its
 * installation before anything else, so most of them end up with one or two.
 */
export function share(jobs, machines) {
  const shares = Array.from({ length: machines }, () => ({
    jobs: [],
    engines: [],
    lanes: Array.from({ length: LANES }, () => 0),
  }));
  const longest = [...jobs].sort((a, b) => b.seconds - a.seconds || a.key.localeCompare(b.key));
  for (const job of longest) {
    const install = (one) => (one.engines.includes(job.engine) ? 0 : INSTALL);
    const after = (one) => Math.min(...one.lanes) + install(one) + job.seconds;
    // Break ties by the busier lane. Otherwise the first machine starts both long
    // WebKit layout walks at once while the rest are still empty.
    const least = shares.reduce((best, one) => {
      const difference = after(one) - after(best);
      if (difference !== 0) return difference < 0 ? one : best;
      return Math.max(...one.lanes) < Math.max(...best.lanes) ? one : best;
    });
    least.lanes = least.lanes.map((seconds) => seconds + install(least));
    least.lanes[least.lanes.indexOf(Math.min(...least.lanes))] += job.seconds;
    least.jobs.push(job);
    if (!least.engines.includes(job.engine)) least.engines.push(job.engine);
  }
  return shares.map(({ lanes, ...one }) => ({ ...one, seconds: Math.max(...lanes) }));
}

/** Which share of how many: "3/8". */
export function shardOf(text) {
  const [, at, of] = /^(\d+)\/(\d+)$/.exec(text) ?? [];
  if (!of || Number(at) < 1 || Number(at) > Number(of))
    throw new Error(`--shard is a machine and how many there are, as 3/8, not ${text}`);
  return [Number(at), Number(of)];
}

/** The colours a terminal is given: the escape character, a bracket and numbers. */
const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** The first error a log tells, on one line, or else the last thing it says. */
export function firstError(log) {
  const lines = log.replace(COLOURS, "").split(/\r?\n/);
  // Playwright's own, left uncaught, begin with what was asked: "locator.click: Timeout …".
  const told = (line) =>
    /\b(?:[A-Z]\w*)?Error\b[^:]*: \S|^[a-z]+(?:[A-Z][a-z]+)*\.\w+: \S/.test(line) &&
    !/^\s+at /.test(line);
  const at = lines.findIndex(told);
  if (at < 0)
    return (lines.findLast((line) => line.trim()) ?? "It said nothing.").trim().slice(0, 400);
  // What an assertion compares stands on the lines under it.
  const under = lines.slice(at + 1, at + 9);
  const end = under.findIndex((line) => /^\s+at /.test(line));
  return [lines[at], ...(end < 0 ? [] : under.slice(0, end))]
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, 400);
}

/** A message GitHub shows on the run's page (`::error title=…::…`). */
export const annotation = (kind, title, message) => {
  const plain = (text) =>
    text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return `::${kind} title=${plain(title).replaceAll(":", "%3A").replaceAll(",", "%2C")}::${plain(message)}`;
};

const minutes = (seconds) => `${(seconds / 60).toFixed(1)} min`;

/** Ends a check with everything it started; the browsers go with the pipe they were held by. */
function end(child) {
  if (process.platform === "win32")
    spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
  else {
    const all = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // It ended by itself meanwhile.
      }
    };
    all("SIGTERM");
    setTimeout(all, 5_000, "SIGKILL").unref();
  }
}

/** The checks that are running, which end with this process. */
const running = new Set();
process.once("exit", () => running.forEach(end));

/** Runs a command to its end, or to its limit: its exit code, its log and its seconds. */
function once([program, ...args], { cwd, env, limit }) {
  const began = Date.now();
  return new Promise((done) => {
    let log = "";
    const child = spawn(program, args, {
      cwd,
      env: { ...process.env, ...env },
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const late = setTimeout(() => {
      log += `\nError: not done after ${minutes(limit)}, so it was ended\n`;
      end(child);
    }, limit * 1000);
    running.add(child);
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data) => {
        log += data;
      });
    child.once("error", (error) => {
      log += `\nError: ${error.message}\n`;
    });
    child.once("close", (code) => {
      clearTimeout(late);
      running.delete(child);
      done({ code: code ?? 1, log, seconds: Math.round((Date.now() - began) / 1000) });
    });
  });
}

/**
 * Runs the jobs, so many at once, and tells each as it is done. A job that failed comes again after
 * the others, when the machine is quieter, until its tries are used up.
 *
 * @param {ReturnType<typeof jobsOf>} jobs
 * @param {{ lanes?: number, tries?: number, slower?: number, say?: (line: string) => void,
 *   lane?: (at: number) => Promise<Record<string, string>>, ready?: (job: object) => Promise<void>,
 *   keep?: (job: object, turn: number, run: { log: string, code: number }, since: number) => Promise<void>,
 *   least?: number }} options `lane` gives a lane's environment, `ready` waits for what a job needs
 *   first, `keep` puts away what a try left, `least` the seconds every try may take
 */
export async function runAll(jobs, options = {}) {
  const { lanes = 1, tries = 1, slower = 1, say = console.log, least = 180 } = options;
  const queue = [...jobs].sort((a, b) => b.seconds - a.seconds).map((job) => ({ job, turn: 1 }));
  const results = new Map(jobs.map((job) => [job.key, { key: job.key, tries: [] }]));
  const work = async (at) => {
    const env = (await options.lane?.(at)) ?? {};
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { job, turn } = next;
      const since = Date.now();
      let run;
      try {
        await options.ready?.(job);
        run = await once([process.execPath, ...job.command(job.engine)], {
          cwd: job.cwd,
          // A check of the site takes its engine as a word, and may be asked for Firefox.
          env: { ...env, CHECK_ENGINES: job.engine === "firefox" ? "" : job.engine },
          limit: Math.max(least, 60 + 2.5 * job.seconds * slower),
        });
      } catch (error) {
        // What it needs was not to be had: it has failed, and the others go on.
        run = { code: 1, log: `Error: ${error.message}\n`, seconds: 0 };
      }
      const passed = run.code === 0;
      const error = passed ? undefined : firstError(run.log);
      const result = results.get(job.key);
      result.tries.push({ seconds: run.seconds, ...(passed ? {} : { code: run.code, error }) });
      await options.keep?.(job, turn, run, since);
      const again = !passed && turn < tries;
      say(
        `${passed ? "pass " : again ? "again" : "FAIL "} ${job.key} ${run.seconds} s${turn > 1 ? ` (try ${turn})` : ""}`,
      );
      if (!passed) {
        say(`::group::${job.key}, what try ${turn} said`);
        say(run.log.trimEnd());
        say("::endgroup::");
        if (again) queue.push({ job, turn: turn + 1 });
        else say(annotation("error", job.key, error));
      } else if (turn > 1) say(annotation("warning", `${job.key} is flaky`, result.tries[0].error));
      result.result = passed ? (turn > 1 ? "flaky" : "passed") : "failed";
    }
  };
  await Promise.all(Array.from({ length: Math.min(lanes, jobs.length) }, (_, at) => work(at)));
  return [...results.values()];
}

/** What the run's page shows of one machine: what did not simply pass, then everything's seconds. */
export function summary(title, results) {
  const count = (kind) => results.filter(({ result }) => result === kind).length;
  const cell = (text) => text.replaceAll("|", "\\|").replaceAll("<", "&lt;");
  const spent = ({ tries }) => tries.reduce((sum, { seconds }) => sum + seconds, 0);
  const notes = results
    .filter(({ result }) => result !== "passed")
    .map(({ key, result, tries }) => `| ${result} | ${key} | ${cell(tries[0].error ?? "")} |`);
  return [
    `### ${title}: ${count("passed")} passed, ${count("flaky")} flaky, ${count("failed")} failed`,
    ...(notes.length > 0 ? ["", "| | Check | First error |", "| --- | --- | --- |", ...notes] : []),
    "",
    "<details><summary>Seconds</summary>",
    "",
    "| Check | Seconds |",
    "| --- | ---: |",
    ...[...results]
      .sort((a, b) => spent(b) - spent(a))
      .map((one) => `| ${one.key} | ${spent(one)} |`),
    "",
    "</details>",
    "",
  ].join("\n");
}

/** Where checks put their pictures: the folders of target that are named for one. */
const PICTURES = /(?:-browser|-panel)$|^web-checks$/;

/** Copies the pictures written since then, the ones of a failed try. */
async function keepPictures(since, into) {
  for (const folder of await readdir(target, { withFileTypes: true })) {
    if (!folder.isDirectory() || !PICTURES.test(folder.name)) continue;
    await cp(join(target, folder.name), join(into, folder.name), {
      recursive: true,
      filter: async (path) => {
        const entry = await stat(path);
        return entry.isDirectory() || entry.mtimeMs >= since;
      },
    });
  }
}

/** Every results.json below a folder, as several machines leave one each. */
async function resultsIn(folder) {
  const files = await readdir(folder, { recursive: true });
  const read = files
    .filter((file) => basename(file) === "results.json")
    .map(async (file) => JSON.parse(await readFile(join(folder, file), "utf8")));
  return (await Promise.all(read)).flat();
}

/**
 * The table by what runs measured: the middle of each job's passed tries, the others as they were. It
 * is in Linux's seconds, so a Mac's count for that much less.
 */
export function learned(seconds, results) {
  const seen = new Map();
  for (const { key, on, tries } of results)
    for (const { seconds, code } of tries)
      if (code === undefined)
        seen.set(key, [
          ...(seen.get(key) ?? []),
          Math.round(on === "mac" ? seconds / MAC : seconds),
        ]);
  const known = new Set(jobsOf(CHECKS).map((job) => job.key));
  const all = { ...seconds };
  for (const [key, times] of seen)
    all[key] = times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
  return Object.fromEntries(
    Object.entries(all)
      .filter(([key]) => known.has(key))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

async function main() {
  const { values, positionals: names } = parseArgs({
    allowPositionals: true,
    options: {
      engines: { type: "string" },
      on: { type: "string" },
      shard: { type: "string", default: "1/1" },
      lanes: { type: "string" },
      tries: { type: "string", default: process.env.CI ? "2" : "1" },
      list: { type: "boolean", default: false },
      needs: { type: "boolean", default: false },
      learn: { type: "string" },
    },
  });
  const seconds = JSON.parse(await readFile(table, "utf8"));
  if (values.learn !== undefined) {
    const next = learned(seconds, await resultsIn(resolve(values.learn)));
    await writeFile(table, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`${Object.keys(next).length} checks have their seconds in ${table}`);
    return;
  }
  const chosen = choose(jobsOf(CHECKS, seconds), {
    names,
    engines: values.engines?.split(","),
    on: values.on,
  });
  const [at, of] = shardOf(values.shard);
  const mine = share(chosen, of)[at - 1];
  if (values.needs) {
    console.log(mine.engines.join(" "));
    return;
  }
  if (values.list) {
    for (const job of mine.jobs) console.log(`${String(job.seconds).padStart(5)} s  ${job.key}`);
    console.log(`${mine.jobs.length} checks, about ${minutes(mine.seconds)}, ${LANES} at once`);
    return;
  }
  if (mine.jobs.length === 0) throw new Error("Nothing to check");

  const lanes = Number(values.lanes ?? Math.max(1, Math.min(4, availableParallelism() >> 1)));
  const tries = Number(values.tries);
  if (!(lanes >= 1) || !(tries >= 1)) throw new Error("--lanes and --tries are whole numbers");
  const out = join(target, "browser-checks");
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  // One after another: they prepare the app's packages in one folder, and the first to come does it.
  let before = Promise.resolve();
  const lane = (at) => {
    const mineNow = before.then(async () => {
      const server = await previewServer();
      await fetch(`${server.url}/src/main.tsx`, { signal: AbortSignal.timeout(120_000) });
      console.log(`Lane ${at + 1}: ${server.url}`);
      return { CHECK_URL: server.url };
    });
    before = mineNow.catch(() => undefined);
    return mineNow;
  };
  // The site's checks look at what is built, once for all of them.
  let built;
  const ready = async (job) => {
    if (!job.built) return;
    built ??= once([process.execPath, "--run", "build"], { cwd: web, limit: 300 }).then(
      ({ code, log }) => {
        if (code === 0) return;
        // A second try builds it again.
        built = undefined;
        throw new Error(`The site could not be built.\n${log}`);
      },
    );
    await built;
  };
  const keep = async (job, turn, run, since) => {
    const name = `${job.key.replace(":", "-")}${turn > 1 ? `-${turn}` : ""}`;
    await writeFile(join(out, `${name}.log`), run.log);
    if (run.code !== 0) await keepPictures(since, join(out, name));
  };

  const began = Date.now();
  const system = process.platform === "darwin" ? "mac" : process.platform;
  console.log(`${mine.jobs.length} checks in ${lanes} ${lanes === 1 ? "lane" : "lanes"}`);
  const slower = process.platform === "darwin" ? MAC : 1;
  const results = await runAll(mine.jobs, { lanes, tries, slower, lane, ready, keep });
  const told = results.map(({ key, ...rest }) => ({ key, on: system, ...rest }));
  await writeFile(join(out, "results.json"), `${JSON.stringify(told, null, 1)}\n`);
  const title = `Browser checks ${values.shard} on ${system}`;
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary(title, results));
  const failed = results.filter(({ result }) => result === "failed");
  const flaky = results.filter(({ result }) => result === "flaky");
  const spent = minutes((Date.now() - began) / 1000);
  console.log(
    `${results.length - failed.length} of ${results.length} passed in ${spent}, ${flaky.length} of them flaky`,
  );
  for (const { key, tries } of flaky) console.log(`flaky: ${key}: ${tries[0].error}`);
  for (const { key, tries } of failed) console.log(`failed: ${key}: ${tries.at(-1).error}`);
  // Its servers hold nothing back (preview-server.mjs), and end with it.
  process.exit(failed.length > 0 ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
