// What a night of the app's checks on Macs found (.github/workflows/nightly-mac.yml).
//
//   node .github/scripts/night-report.mjs --jobs <jobs.json> --results <folder> --out <folder>
//        --run <url> --commit <sha>
//
// Reads what GitHub says of the run's jobs and the results each machine kept, and writes state.txt
// and body.md for the issue:
//
//   fault   a check failed or needed a second try, or a part ended before its checks: the issue is
//           opened, or added to
//   whole   every part was checked and passed at once: the issue is closed
//   lost    nothing failed, but a Mac died under a part. That says nothing of the app. The night is
//           not green, so the next one asks again
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ERROR_LIMIT = 300;

/** Text a check wrote, as code: on one line, and with nothing in it that GitHub would read. */
const code = (text) =>
  `\`${text.replaceAll("`", "'").replace(/\s+/g, " ").trim().slice(0, ERROR_LIMIT)}\``;

/** Which part a job or a folder of results is of: "WebKit on a Mac (3 of 4)", "browser-night-3". */
const partOf = (name) => /\((\d+) of \d+\)/.exec(name)?.[1] ?? /-(\d+)$/.exec(name)?.[1];

/**
 * @param {readonly { name: string, conclusion: string | null,
 *   steps?: readonly { name: string, conclusion: string | null }[] }[]} jobs the run's jobs
 * @param {ReadonlyMap<string, readonly { key: string, result: string,
 *   tries: readonly { error?: string }[] }[]>} results each part's, by its number
 */
export function report(jobs, results) {
  const lines = [];
  const lost = [];
  for (const { name, conclusion, steps = [] } of jobs) {
    const part = partOf(name);
    if (!part) continue;
    const wrong = (results.get(part) ?? []).filter(({ result }) => result !== "passed");
    for (const { key, result, tries } of wrong)
      lines.push(`- ${result}: ${code(key)}: ${code(tries[0]?.error ?? "it said nothing")}`);
    if (conclusion === "success" || wrong.some(({ result }) => result === "failed")) continue;
    // A machine that died left the step it was in without an end.
    const ended = steps.find((step) => step.conclusion && step.conclusion !== "success");
    if (ended)
      lines.push(
        `- ${name}: ${code(ended.name)} was ${ended.conclusion}, and no failed check says why.`,
      );
    else lost.push(name);
  }
  const state = lines.length > 0 ? "fault" : lost.length > 0 ? "lost" : "whole";
  const heads = {
    fault:
      "The app's checks found something in WebKit on GitHub's Macs. A flaky one, which passed at its second try, is a fault to cure too (docs/verification.md).",
    lost: "Nothing failed, but not everything was checked.",
    whole: "Every check passed on GitHub's Macs at its first try.",
  };
  const missing = lost.map((name) => `- ${name}: GitHub lost its Mac. The next night asks again.`);
  return { state, body: [heads[state], "", ...lines, ...missing].join("\n").trim() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: Object.fromEntries(
      ["jobs", "results", "out", "run", "commit"].map((name) => [name, { type: "string" }]),
    ),
  });
  const { jobs } = JSON.parse(readFileSync(values.jobs, "utf8"));
  const folders = existsSync(values.results) ? readdirSync(values.results) : [];
  const results = new Map(
    folders
      .map((folder) => [partOf(folder), join(values.results, folder, "results.json")])
      .filter(([part, file]) => part && existsSync(file))
      .map(([part, file]) => [part, JSON.parse(readFileSync(file, "utf8"))]),
  );
  const { state, body } = report(jobs, results);
  mkdirSync(values.out, { recursive: true });
  writeFileSync(join(values.out, "state.txt"), state);
  writeFileSync(join(values.out, "body.md"), `${body}\n\nCommit ${values.commit}. ${values.run}\n`);
  console.log(`${state}\n\n${body}`);
}
