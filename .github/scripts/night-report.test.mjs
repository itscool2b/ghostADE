import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { report } from "./night-report.mjs";

const NAMES = ["Check out", "Set up JavaScript", "Check what the pull requests' runs check"];
/** A part's job; `at` is the step that did not end well, and how it ended. */
const job = (part, conclusion, at, ended = conclusion) => ({
  name: `WebKit on a Mac (${part} of 4)`,
  conclusion,
  steps: NAMES.map((name, i) => ({
    name,
    conclusion: at === undefined || i < at ? "success" : i === at ? ended : "skipped",
  })),
});
/** GitHub gives no end to the steps of a machine it lost: run 52178437909, 27 December 2026. */
const lost = (part, conclusion) => ({
  ...job(part, conclusion),
  steps: NAMES.map((name, i) => ({ name, conclusion: i === 0 ? "success" : null })),
});
const passed = { key: "chat-1:webkit", result: "passed", tries: [{ seconds: 9 }] };
const wrong = (key, result, error) => ({ key, result, tries: [{ seconds: 9, code: 1, error }] });
const others = [{ name: "plan", conclusion: "success", steps: [] }];
const all = (...parts) => [...others, ...parts];

test("a night that passed at once is whole", () => {
  const { state, body } = report(
    all(job(1, "success"), job(2, "success")),
    new Map([
      ["1", [passed]],
      ["2", [passed]],
    ]),
  );
  assert.equal(state, "whole");
  assert.equal(body, "Every check passed on GitHub's Macs at its first try.");
});

test("a failed check is a fault, and so is one that passed at its second try in a green night", () => {
  const failed = report(
    all(job(1, "failure", 2), job(2, "success")),
    new Map([["1", [passed, wrong("tour:webkit", "failed", "AssertionError: it stood\n  still")]]]),
  );
  assert.equal(failed.state, "fault");
  assert.match(failed.body, /^- failed: `tour:webkit`: `AssertionError: it stood still`$/m);
  assert.doesNotMatch(failed.body, /no failed check|lost/);
  const flaky = report(
    all(job(1, "success")),
    new Map([["1", [passed, wrong("opening:webkit", "flaky", "TypeError: reading 'says'")]]]),
  );
  assert.equal(flaky.state, "fault");
  assert.match(flaky.body, /^- flaky: `opening:webkit`: `TypeError: reading 'says'`$/m);
});

test("a Mac that died is no fault of the app, however GitHub ends its job", () => {
  for (const conclusion of ["failure", "cancelled"]) {
    const alone = report(all(job(1, "success"), lost(3, conclusion)), new Map([["1", [passed]]]));
    assert.equal(alone.state, "lost");
    assert.match(alone.body, /^- WebKit on a Mac \(3 of 4\): GitHub lost its Mac\./m);
  }
  // Beside a fault it is said as well: what it had to check was not.
  const both = report(
    all(job(1, "success"), lost(3, "failure")),
    new Map([["1", [wrong("opening:webkit", "flaky", "TypeError")]]]),
  );
  assert.equal(both.state, "fault");
  assert.match(both.body, /flaky: `opening:webkit`[\s\S]*GitHub lost its Mac/);
});

test("a part that ended before its checks is a fault, or it would stay unseen every night", () => {
  for (const [conclusion, ended] of [
    ["failure", "failure"],
    ["cancelled", "cancelled"],
  ]) {
    const { state, body } = report(all(job(2, conclusion, 1, ended)), new Map());
    assert.equal(state, "fault");
    assert.match(body, new RegExp(`\\(2 of 4\\): \`Set up JavaScript\` was ${ended}, and no`));
  }
});

test("what a check wrote is only ever read as code", () => {
  const error = `Error: \`@someone\` <b>&\n${"x".repeat(900)}`;
  const { body } = report(
    all(job(1, "failure", 2)),
    new Map([["1", [wrong("a:b", "failed", error)]]]),
  );
  const [line] = body.split("\n").filter((one) => one.startsWith("- "));
  assert.equal(line.split("`").length, 5, line);
  assert.match(line, /`Error: '@someone' <b>& x+`$/);
  assert.ok(line.length < 340);
});

test("the command reads GitHub's jobs and the machines' folders, one of them missing", () => {
  const folder = mkdtempSync(join(tmpdir(), "ghost-night-"));
  mkdirSync(join(folder, "results", "browser-night-1"), { recursive: true });
  writeFileSync(
    join(folder, "results", "browser-night-1", "results.json"),
    JSON.stringify([passed]),
  );
  writeFileSync(
    join(folder, "jobs.json"),
    JSON.stringify({ total_count: 3, jobs: all(job(1, "success"), lost(2, "failure")) }),
  );
  const args = { jobs: "jobs.json", results: "results", out: "out" };
  const run = () =>
    execFileSync(process.execPath, [
      fileURLToPath(new URL("night-report.mjs", import.meta.url)),
      ...Object.entries(args).flatMap(([name, path]) => [`--${name}`, join(folder, path)]),
      ...["--run", "https://example.test/1", "--commit", "abc"],
    ]);
  run();
  const read = (name) => readFileSync(join(folder, "out", name), "utf8");
  assert.equal(read("state.txt"), "lost");
  assert.match(read("body.md"), /\n\nCommit abc\. https:\/\/example\.test\/1\n$/);
  // A night in which no machine kept anything.
  args.results = "nothing";
  run();
  assert.equal(read("state.txt"), "lost");
});
