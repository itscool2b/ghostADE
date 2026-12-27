import assert from "node:assert/strict";
import test from "node:test";
import {
  dispatchFields,
  excerpt,
  formatBill,
  parseOptions,
  summarizeBill,
  verdict,
} from "./remote-check.mjs";

test("with no options a run checks Linux with the whole workspace, Clippy and the frontend", () => {
  assert.deepEqual(parseOptions([]), {
    ci: false,
    os: "linux",
    tests: "--workspace",
    clippy: true,
    frontend: true,
    smoke: "none",
    browser: "none",
    ref: undefined,
    watch: undefined,
    wait: true,
  });
});

test("--ref names a branch to check as GitHub has it, and only a plain branch name", () => {
  assert.equal(parseOptions(["--ref", "main"]).ref, "main");
  assert.equal(parseOptions(["--ref", "codex/check-ref"]).ref, "codex/check-ref");
  assert.throws(() => parseOptions(["--ref", "-main"]), /--ref takes a branch name/u);
  assert.throws(() => parseOptions(["--ref", "main; echo"]), /--ref takes a branch name/u);
  assert.throws(() => parseOptions(["--ref", "a..b"]), /--ref takes a branch name/u);
});

test("options narrow the run and pass through as workflow fields", () => {
  const options = parseOptions([
    "--os",
    "windows",
    "--tests",
    "-p ghost-core --lib chatstore",
    "--no-clippy",
    "--no-frontend",
    "--smoke",
    "stream chat",
    "--browser",
    "tour settings-1:webkit layout-*",
  ]);
  assert.deepEqual(dispatchFields(options), [
    "-f",
    "os=windows",
    "-f",
    "tests=-p ghost-core --lib chatstore",
    "-f",
    "clippy=false",
    "-f",
    "frontend=false",
    "-f",
    "smoke=stream chat",
    "-f",
    "browser=tour settings-1:webkit layout-*",
  ]);
});

test("unknown systems, smoke scenarios, run ids and stray arguments are refused", () => {
  assert.throws(() => parseOptions(["--os", "freebsd"]), /--os must be one of/u);
  assert.throws(() => parseOptions(["--smoke", "stream crash"]), /--smoke takes/u);
  assert.throws(() => parseOptions(["--watch", "12; rm -rf"]), /--watch takes a run id/u);
  assert.throws(() => parseOptions(["extra"]), /Unexpected argument/u);
  assert.throws(() => parseOptions(["--bogus"]), /Unknown option/u);
});

test("empty strings mean none, and a watch takes no new run", () => {
  const options = parseOptions([
    "--tests",
    " ",
    "--smoke",
    "",
    "--watch",
    "45468004911",
    "--no-wait",
  ]);
  assert.equal(options.tests, "none");
  assert.equal(options.smoke, "none");
  assert.equal(options.watch, "45468004911");
  assert.equal(options.wait, false);
});

test("the bill adds up the net amounts, largest part first, and leaves out free parts", () => {
  const bill = summarizeBill({
    usageItems: [
      { product: "Actions", sku: "actions_linux", netAmount: 1.974 },
      { product: "Actions", sku: "actions_macos", netAmount: 75.578 },
      { product: "Actions", sku: "actions_storage", netAmount: 0.095964841 },
      { product: "Actions", sku: "actions_windows", netAmount: 16.964 },
      { product: "Actions", sku: "actions_linux_arm", netAmount: 0 },
    ],
  });
  assert.equal(
    formatBill(bill),
    "$94.61 this month so far (Mac $75.58, Windows $16.96, Linux $1.97, storage $0.10)",
  );
  assert.equal(formatBill(summarizeBill({ usageItems: [] })), "$0.00 this month so far");
  assert.equal(formatBill(summarizeBill(undefined)), "$0.00 this month so far");
});

test("the full run takes a branch or a run to follow, and nothing that leaves a part out", () => {
  assert.equal(parseOptions(["--ci"]).ci, true);
  const options = parseOptions(["--ci", "--ref", "codex/work", "--watch", "12", "--no-wait"]);
  assert.deepEqual([options.ref, options.watch, options.wait], ["codex/work", "12", false]);
  for (const part of [
    ["--os", "macos"],
    ["--browser", "tour"],
    ["--no-clippy"],
    ["--tests", "none"],
  ])
    assert.throws(() => parseOptions(["--ci", ...part]), /The full run is always all of it/u);
});

const job = (name, conclusion, ...notes) => ({ id: name.length, name, conclusion, notes });
const error = (message, title) => ({ annotation_level: "failure", title, message });
const exit = error("Process completed with exit code 1.");

test("what failed is told by its first errors, and the last job adds nothing to them", () => {
  const { failed, dropped, flaky } = verdict([
    job("static checks", "success"),
    job("browser (2 of 8)", "failure", error("a late frame", "tour:webkit"), exit),
    job("rust tests (windows-2025)", "failure", exit),
    job("everything passed", "failure", exit),
  ]);
  assert.deepEqual(failed, [
    { id: 16, name: "browser (2 of 8)", why: ["tour:webkit: a late frame"] },
    { id: 25, name: "rust tests (windows-2025)", why: ["Process completed with exit code 1."] },
  ]);
  assert.deepEqual([dropped, flaky], [[], []]);
});

test("a failed step is told by what it said itself", () => {
  const at = "rust tests (windows-2025)\tInstall each agent\t";
  const log = [
    `${at}\uFEFF2026-12-27T20:16:29.7864110Z ##[group]Run built=$(find target)`,
    `${at}2026-12-27T20:16:29.7864800Z ^[[36;1mbuilt=$(find target)^[[0m`,
    `${at}2026-12-27T20:16:29.7876629Z   CARGO_TERM_COLOR: always`,
    `${at}2026-12-27T20:16:29.7877582Z ##[endgroup]`,
    `${at}2026-12-27T20:16:29.8600000Z ^[[1mlooking^[[0m`,
    `${at}2026-12-27T20:16:29.8609530Z   find:\ttarget: No such file or directory`,
    `${at}2026-12-27T20:16:29.8648621Z ##[error]Process completed with exit code 1.`,
    "",
  ].join("\n");
  const said = [
    "looking",
    "  find:\ttarget: No such file or directory",
    "##[error]Process completed with exit code 1.",
  ];
  assert.equal(excerpt(log, 60), said.join("\n"));
  assert.equal(excerpt(log, 2), said.slice(-2).join("\n"));
});

test("a job GitHub had no machine for is told apart from one that failed", () => {
  const { failed, dropped } = verdict([
    job(
      "browser on a Mac (1 of 2)",
      "failure",
      error("The job was not acquired by Runner of type hosted even after multiple attempts"),
    ),
    job("rust tests (macos-26-intel)", "cancelled"),
    job(
      "clippy and the app (macos-26-intel)",
      "failure",
      error("The hosted runner lost communication with the server."),
    ),
    job("everything passed", "failure", exit),
  ]);
  assert.deepEqual(failed, []);
  assert.deepEqual(dropped, [
    "browser on a Mac (1 of 2)",
    "rust tests (macos-26-intel)",
    "clippy and the app (macos-26-intel)",
  ]);
});

test("a check that passed only on its second try is told, though its job is green", () => {
  const { failed, flaky } = verdict([
    job(
      "browser (3 of 8)",
      "success",
      { annotation_level: "warning", title: "plan:webkit is flaky", message: "Error: late" },
      { annotation_level: "warning", title: "Node.js 20 is deprecated", message: "soon" },
    ),
  ]);
  assert.deepEqual([failed, flaky], [[], ["plan:webkit is flaky: Error: late"]]);
});
