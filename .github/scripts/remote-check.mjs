// Runs a branch's checks on GitHub's machines instead of this PC, waits for them, prints what failed
// and why, and reports the month's GitHub bill so far, which the owner asked to hear every time a build
// runs (24 November 2026).
//
//   node .github/scripts/remote-check.mjs --ci [--ref <branch or tag>] [--watch <run id>] [--no-wait]
//
// The full run a merge needs (.github/workflows/ci.yml), of everything and always all of it: the one
// the branch's pull request started for this commit, or a new one. It tells each job as it ends, then
// the first error of every check that failed and every check that needed a second try. Jobs that GitHub
// itself dropped it asks for again, in the same run; what failed on its own account it never does.
//
//   node .github/scripts/remote-check.mjs [options]
//
// What one change needs while it is made (.github/workflows/check.yml):
//     --os linux|windows|macos   the system to check on (linux)
//     --tests "<args>"|none      arguments for cargo test (--workspace)
//     --no-clippy                skip rustfmt and Clippy
//     --no-frontend              skip pnpm lint, typecheck and the TypeScript tests
//     --smoke stream|chat|all    smoke runs of the real app (none)
//     --browser "<checks>"       browser checks by name: "tour settings-1:webkit layout-*" (none)
//     --ref <branch>             check that branch as GitHub has it (main, say) instead of this one
//     --watch <run id>           wait for a run already started instead of starting one
//     --no-wait                  start the run and return
//
// Without --ref, this checkout's branch must be pushed: the run checks out what GitHub has. Needs
// `gh`; the bill needs its `user` scope (`gh auth refresh -h github.com -s user`), and without it the
// bill is reported as unreadable, never guessed.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const SYSTEMS = ["linux", "windows", "macos"];
const POLL_MS = 20_000;

const VALUED = new Set(["--os", "--tests", "--smoke", "--browser", "--ref", "--watch"]);
// A branch name git accepts and a shell or a URL cannot misread.
const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/u;

/** The run's settings from the command line. Throws on anything it does not know. */
export function parseOptions(argv) {
  // An option's value may itself start with "-" (--tests "-p ghost-core"): join it to its option,
  // which parseArgs would otherwise read as a second option.
  const joined = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (VALUED.has(argv[index]) && index + 1 < argv.length) {
      joined.push(`${argv[index]}=${argv[index + 1]}`);
      index += 1;
    } else {
      joined.push(argv[index]);
    }
  }
  const { values, positionals } = parseArgs({
    args: joined,
    allowPositionals: true,
    options: {
      ci: { type: "boolean", default: false },
      os: { type: "string", default: "linux" },
      tests: { type: "string", default: "--workspace" },
      "no-clippy": { type: "boolean", default: false },
      "no-frontend": { type: "boolean", default: false },
      smoke: { type: "string", default: "none" },
      browser: { type: "string", default: "none" },
      ref: { type: "string" },
      watch: { type: "string" },
      "no-wait": { type: "boolean", default: false },
    },
  });
  if (values.ref !== undefined && !BRANCH.test(values.ref)) {
    throw new Error("--ref takes a branch name");
  }
  if (positionals.length > 0) throw new Error(`Unexpected argument: ${positionals[0]}`);
  if (values.ci) {
    const others = joined.filter((arg) => !/^--(?:ci|ref|watch|no-wait)\b/u.test(arg));
    if (others.length > 0) throw new Error(`The full run is always all of it: ${others[0]}`);
  }
  if (!SYSTEMS.includes(values.os)) throw new Error(`--os must be one of ${SYSTEMS.join(", ")}`);
  const smoke = values.smoke.trim() || "none";
  for (const scenario of smoke.split(/\s+/u)) {
    if (!["none", "stream", "chat", "all"].includes(scenario)) {
      throw new Error(`--smoke takes stream, chat, all or none, not ${scenario}`);
    }
  }
  if (values.watch !== undefined && !/^\d+$/u.test(values.watch)) {
    throw new Error("--watch takes a run id");
  }
  return {
    ci: values.ci,
    os: values.os,
    tests: values.tests.trim() || "none",
    clippy: !values["no-clippy"],
    frontend: !values["no-frontend"],
    smoke,
    browser: values.browser.trim() || "none",
    ref: values.ref,
    watch: values.watch,
    wait: !values["no-wait"],
  };
}

/** The `gh workflow run` fields for the options. */
export function dispatchFields(options) {
  return [
    ["os", options.os],
    ["tests", options.tests],
    ["clippy", String(options.clippy)],
    ["frontend", String(options.frontend)],
    ["smoke", options.smoke],
    ["browser", options.browser],
  ].flatMap(([name, value]) => ["-f", `${name}=${value}`]);
}

const LABELS = {
  actions_macos: "Mac",
  actions_windows: "Windows",
  actions_linux: "Linux",
  actions_storage: "storage",
};

/** The month's net amount and its parts from a billing usage summary, largest first. */
export function summarizeBill(summary) {
  const parts = new Map();
  for (const item of summary?.usageItems ?? []) {
    const amount = Number(item.netAmount) || 0;
    const label = LABELS[item.sku] ?? `${item.product} ${item.sku}`.trim();
    parts.set(label, (parts.get(label) ?? 0) + amount);
  }
  const total = [...parts.values()].reduce((sum, amount) => sum + amount, 0);
  return {
    total,
    parts: [...parts]
      .filter(([, amount]) => amount >= 0.005)
      .sort((a, b) => b[1] - a[1])
      .map(([label, amount]) => ({ label, amount })),
  };
}

/** One line a person reads: "$94.61 this month so far (Mac $75.58, Windows $16.96)". */
export function formatBill(bill) {
  const money = (amount) => `$${amount.toFixed(2)}`;
  const parts = bill.parts.map(({ label, amount }) => `${label} ${money(amount)}`).join(", ");
  return `${money(bill.total)} this month so far${parts ? ` (${parts})` : ""}`;
}

// What GitHub writes when a machine was not to be had, or was lost: nothing the code did.
const DROPPED =
  /not acquired by Runner|lost communication with the server|received a shutdown signal|hosted runner encountered an error/iu;

/**
 * Why a run did not pass, from its jobs and what GitHub notes on each.
 *
 * @param {{ id: number, name: string, conclusion: string,
 *   notes: { annotation_level: string, title?: string, message?: string }[] }[]} jobs
 */
export function verdict(jobs) {
  const said = ({ title, message }) => [title, message].filter(Boolean).join(": ");
  const failed = jobs.filter(
    ({ conclusion }) => !["success", "skipped", "neutral"].includes(conclusion),
  );
  const why = (job) => {
    const errors = job.notes.filter(({ annotation_level: level }) => level === "failure");
    // That a step ended with 1 says nothing beside what it failed on.
    const telling = errors.filter(
      ({ message = "" }) => !/^Process completed with exit code/u.test(message),
    );
    return (telling.length > 0 ? telling : errors).map(said);
  };
  // A machine that dies ends its job as cancelled, with or without a word.
  const lost = (job) =>
    job.conclusion === "cancelled" || why(job).some((text) => DROPPED.test(text));
  return {
    // The last job fails with any other and has nothing of its own to say.
    failed: failed
      .filter((job) => !lost(job) && job.name !== "everything passed")
      .map((job) => ({ id: job.id, name: job.name, why: why(job) })),
    dropped: failed.filter(lost).map(({ name }) => name),
    flaky: jobs.flatMap((job) =>
      job.notes.filter(({ title = "" }) => / is flaky$/u.test(title)).map(said),
    ),
  };
}

/**
 * The end of what failed steps said, from `gh run view --log-failed`: without the job, the step and the
 * time in front of each line, the colors, and the command that GitHub prints with its variables first.
 */
export function excerpt(log, lines) {
  const said = [];
  let folded = false;
  for (const line of log.split("\n")) {
    const text = line
      .replace(/^[^\t]*\t[^\t]*\t/u, "")
      .replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/u, "")
      // gh writes the escape character out, as ^[.
      .replace(/\^\[\[[\d;]*m/gu, "")
      .trimEnd();
    if (text.startsWith("##[group]Run ")) folded = true;
    if (!folded && text) said.push(text);
    if (text === "##[endgroup]") folded = false;
  }
  return said.slice(-lines).join("\n");
}

function gh(args, options = {}) {
  for (let left = options.tries ?? 1; ; left -= 1) {
    try {
      return execFileSync("gh", args, {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", options.quiet ? "ignore" : "pipe"],
      });
    } catch (error) {
      // A question that changes nothing is asked again: a run is watched for longer than a
      // connection holds.
      if (left <= 1) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5_000);
    }
  }
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

/** The bill line, or why it cannot be read. */
function billLine() {
  try {
    const repo = JSON.parse(gh(["repo", "view", "--json", "owner"]));
    const owner = repo.owner.login;
    const type = gh(["api", `users/${owner}`, "--jq", ".type"]).trim();
    const path =
      type === "Organization"
        ? `organizations/${owner}/settings/billing/usage/summary`
        : `users/${owner}/settings/billing/usage/summary`;
    return `GitHub bill: ${formatBill(summarizeBill(JSON.parse(gh(["api", path], { quiet: true }))))}.`;
  } catch {
    return "GitHub bill: unreadable here. It needs gh's user scope (gh auth refresh -h github.com -s user); github.com/settings/billing shows it.";
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The run of this workflow for a commit that is still good to follow, or nothing. */
function running(workflow, head) {
  const fields = "databaseId,status,conclusion";
  const runs = JSON.parse(
    gh([
      "run",
      "list",
      "--workflow",
      workflow,
      "--commit",
      head,
      "--limit",
      "10",
      "--json",
      fields,
    ]),
  );
  return runs.find((run) => run.conclusion !== "cancelled")?.databaseId;
}

/** Starts the run for the pushed branch (or --ref's) and returns its id. */
async function start(options) {
  const workflow = options.ci ? "ci.yml" : "check.yml";
  const branch = options.ref ?? git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch === "HEAD") {
    throw new Error(
      "Check out a branch first, or name one with --ref: the run checks out a branch.",
    );
  }
  const [pushed] = git([
    "ls-remote",
    "origin",
    `refs/heads/${branch}`,
    `refs/tags/${branch}`,
  ]).split(/\s+/u);
  if (options.ref !== undefined && !pushed) throw new Error(`GitHub has no branch ${branch}.`);
  const head = options.ref === undefined ? git(["rev-parse", "HEAD"]) : pushed;
  if (pushed !== head) {
    throw new Error(
      `Push ${branch} first: GitHub has ${pushed ? pushed.slice(0, 8) : "no such branch"}, this checkout has ${head.slice(0, 8)}.`,
    );
  }
  if (options.ci) {
    // The pull request's own run, or one somebody started: two of the same would take turns.
    const already = running(workflow, head);
    if (already !== undefined) return String(already);
  }
  const since = Date.now() - 5_000;
  const fields = options.ci ? [] : dispatchFields(options);
  gh(["workflow", "run", workflow, "--ref", branch, ...fields]);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await sleep(2_000);
    const runs = JSON.parse(
      gh([
        "run",
        "list",
        "--workflow",
        workflow,
        "--branch",
        branch,
        "--event",
        "workflow_dispatch",
        "--limit",
        "10",
        "--json",
        "databaseId,headSha,createdAt",
      ]),
    );
    const run = runs.find((item) => item.headSha === head && Date.parse(item.createdAt) >= since);
    if (run) return String(run.databaseId);
  }
  throw new Error("The run did not appear within a minute; see the Actions tab.");
}

const minutes = ({ startedAt, completedAt }) =>
  `${Math.round((Date.parse(completedAt) - Date.parse(startedAt)) / 60_000)} min`;

/** Waits for the run, printing each finished step once, or of a full run each job. */
async function watch(id, whole) {
  const printed = new Set();
  for (;;) {
    const run = JSON.parse(
      gh(["run", "view", id, "--json", "status,conclusion,attempt,jobs"], { tries: 10 }),
    );
    for (const job of run.jobs ?? []) {
      if (whole) {
        const key = `${run.attempt}/${job.databaseId}`;
        if (job.status !== "completed" || printed.has(key)) continue;
        printed.add(key);
        const mark =
          job.conclusion === "success" ? "ok  " : job.conclusion.slice(0, 4).toUpperCase();
        console.log(`  ${mark} ${job.name}, ${minutes(job)}`);
        continue;
      }
      for (const step of job.steps ?? []) {
        const key = `${job.name}/${step.number}`;
        if (step.status !== "completed" || step.conclusion === "skipped" || printed.has(key))
          continue;
        printed.add(key);
        console.log(
          `  ${step.conclusion === "success" ? "ok  " : "FAIL"} ${job.name}: ${step.name}`,
        );
      }
    }
    if (run.status === "completed") return run;
    await sleep(POLL_MS);
  }
}

/** Each job with what GitHub notes on it: errors, warnings and why a machine was lost. */
const noted = (jobs) =>
  jobs.map((job) => ({
    id: job.databaseId,
    name: job.name,
    conclusion: job.conclusion,
    notes: JSON.parse(
      gh(["api", `repos/{owner}/{repo}/check-runs/${job.databaseId}/annotations?per_page=100`], {
        tries: 5,
      }),
    ),
  }));

/** Follows the full run to its end and tells what it found. Whether it passed. */
async function follow(id) {
  for (let again = 0; ; again += 1) {
    const run = await watch(id, true);
    const { failed, dropped, flaky } = verdict(noted(run.jobs));
    if (run.conclusion !== "success" && failed.length === 0 && dropped.length > 0 && again < 3) {
      console.log(`GitHub dropped ${dropped.join(", ")}: asking for them again.`);
      gh(["run", "rerun", id, "--failed"], { tries: 3 });
      await sleep(POLL_MS);
      continue;
    }
    for (const job of failed) {
      console.log(`\n${job.name} failed:`);
      if (job.why.some((text) => !text.startsWith("Process completed")))
        for (const text of job.why) console.log(`  ${text}`);
      else console.log(excerpt(gh(["run", "view", "--job", String(job.id), "--log-failed"]), 60));
    }
    if (dropped.length > 0) console.log(`\nWithout a machine: ${dropped.join(", ")}`);
    if (flaky.length > 0)
      console.log(
        `\nPassed only on a second try. Cure these, in the check or in the app:\n  ${flaky.join("\n  ")}`,
      );
    return run.conclusion === "success";
  }
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const id = options.watch ?? (await start(options));
  const url = gh(["run", "view", id, "--json", "url", "--jq", ".url"]).trim();
  console.log(`${options.ci ? "CI" : "Check"} run ${id}: ${url}`);
  console.log(billLine());
  if (!options.wait) return;
  if (options.ci) {
    const passed = await follow(id);
    console.log(`\nCI run ${id}: ${passed ? "everything passed" : "not to be merged"}.`);
    console.log(billLine());
    process.exitCode = passed ? 0 : 1;
    return;
  }
  const { conclusion } = await watch(id);
  console.log(`Check run ${id}: ${conclusion}.`);
  if (conclusion !== "success") console.log(excerpt(gh(["run", "view", id, "--log-failed"]), 150));
  console.log(billLine());
  process.exitCode = conclusion === "success" ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
