# Verifying a change on Windows, macOS and Linux

Three steps, and each is the reason the next one is short:

1. **At your desk**: what the change touches ([developing in Ghost](developing-in-ghost.md)).
2. **[Check](#check-one-question-one-system)**: one question, on the one system that can answer it.
3. **[CI](#ci-everything-in-one-run)**: everything, in one run, on the commit to be merged.

## CI: everything in one run

`.github/workflows/ci.yml` always runs all there is to check. It has no inputs and no path filters:
no part can be left out, and none asked for alone. A pull request to `main` starts it, and each push
to that pull request ends the run before and starts another, so push when the work is finished. A
branch or a tag gets the same run by hand:

```sh
node .github/scripts/remote-check.mjs --ci                 # this branch, or its pull request's run
node .github/scripts/remote-check.mjs --ci --ref <tag>     # a tag deploys no preview of the website
```

It follows the run to its end: a line for each finished job, the first errors of what failed, what
passed only on its second try, and the month's GitHub bill. A run takes 18 to 28 minutes, by how fast a
Mac GitHub gives it, and 44 when `main` has no build of the Rust dependencies to start from (measured on
27 December 2026).

**A change is merged on one run that is green as a whole, on the commit to be merged.** The run's last
job, "everything passed", says so. Greens gathered from several runs, or from a run and a few Checks,
do not add up to it: between them the code moved.

- A job that **failed** is read and cured, first with a Check of that one thing, then with a push.
- A job that **GitHub dropped** (no machine for it, or a machine that died: it has no failed step) is
  asked for again in the same run, which keeps everything that passed: `gh run rerun <run> --failed`.
  The command above does it by itself, at most three times.
- iPhone, installers, Hermes, the harnesses and Godot have workflows of their own. Each runs once,
  when the change touches it.

### What runs where

| Job | Machines | What it does |
|---|---|---|
| static checks | Linux | Lint, the style gate, types, unit tests, formatting, the workflows and their scripts |
| website and relay runtimes | Linux | The built Worker, the relay in the Workers runtime, verified downloads |
| browser | 8 Linux | Every browser check of the app and the site, but for what the Macs take |
| browser on a Mac | 2 Mac | Chats and the site in Apple's own WebKit |
| rust tests | Windows, macOS, Linux | `cargo test --workspace`, the generated bindings, a real install of every one-click agent, the spikes |
| clippy and the app | Windows, macOS, Linux | Clippy, the app built with its frontend, its smoke runs, Windows' WebDriver suite |

- **Twenty jobs, four of them on Macs, is the most a run may have.** GitHub runs twenty at once for an
  account on its free plan, five of them on Macs. Until 27 December 2026 a run had 21 Mac jobs, and a
  cap of two at a time on the browser ones: a full run took two to three hours, nearly all of it
  waiting for itself. A larger plan or a paid service would buy more of the same machines, which
  nothing waits for now.
- **One Mac of the five stays free**, for an iPhone build or a Check beside the run. The Mac's build of
  the app takes longest in any case, so a fifth would end the run no sooner.
- **A Mac does what only a Mac can**: its own build of Ghost, and in its own WebKit the chats, whose
  scrolling and keys go by the system, and the site, which has to be right in Safari. The rest of
  WebKit runs on Linux, three times as fast, and [once a night on Macs](#the-nights).
- **Macs are Intel's** (`macos-26-intel`). The arm64 ones are half as fast again, but GitHub dropped one
  in five of their jobs, and none on Intel.
- `node --test .github/scripts/acceptance-gates.test.mjs`, one of the static checks, holds the workflow
  to all of this.

### The browser checks

`apps/desktop/scripts/browser-checks.mjs` lists every browser check of the app and the site, and is the
one way to run them, at a desk, in Check and in CI:

```sh
pnpm --filter @ghost/desktop checks tour settings-1:webkit "layout-*"
pnpm --filter @ghost/desktop checks --list
```

- **A new check needs one line in `CHECKS`.** No workflow names one.
- Machines share them out by the seconds each takes (`browser-checks.json`), the longest first, so
  every machine ends at about the same time. A check nobody has timed counts as a minute. After a
  batch that adds or slows some, take the times of a green run:
  `gh run download <run> --pattern "browser-*" --dir target/ci-times`, then
  `pnpm --filter @ghost/desktop checks --learn ../../target/ci-times`.
- Every machine runs two at once, each beside a preview server of its own.
- A check takes its browsers from `scripts/engines.mjs`, never from Playwright itself. They start there
  with what each system needs, so that a check finds the same on all of them.
- A failed check shows its whole log in the job, and its first error on the run's page. A file of a
  page that never came is an error there too. Logs, seconds and what it saw are the run's
  `browser-<system>-<n>` artifact.

### A flaky check is a fault

On CI a check that fails runs once more after the others. If it passes then, its job stays green and the
run's page says "`<check>` is flaky" with the error it had. That keeps one bad minute of a machine from
costing a whole run. It does not excuse the check: **find out why, and cure it in the same change**, in
the check or in the app. More than once it was the app: a page that jumped, an Escape that reached the
agent, a bar that never got its ground. Only what the log shows to be the machine's own fault, a lost
network say, is let go. `node .github/scripts/remote-check.mjs --browser "<check>"` runs one alone.

A check that holds on a machine of any speed is written so:

- It waits for what is to be so, not for a number of milliseconds.
- What has to happen before an answer comes, happens while the fixture holds that answer
  (`window.lateAnswers`, `src/dev/late.ts`), or while the page's clock stands (`page.clock`).
- It audits through `scripts/audit.mjs`, the site's tests too, which lets the page come to rest first.
  What fades in has another contrast on its way.
- It waits for a motion with `settled` from the same file. Between two frames WebKit already says that a
  motion is over while the page is still drawn halfway, and a slow machine can take seconds to its next
  frame.
- It asks a page that goes on by itself for everything at once. Between two questions it has gone on.
- It takes the page's clock through `scripts/clock.mjs`, in a browser context of its own. Playwright gives
  the clock to the whole context, and whatever opens there later is drawn by a timer and not by the screen.

### The nights

`.github/workflows/nightly-mac.yml` runs on Macs, at 08:11 UTC, the WebKit checks that pull requests run
on Linux, when `main` has changed since the last green night. A check that failed there, or passed only
at its second try, opens the issue labelled `nightly-mac` or adds to it, and a night in which every check
passed at once closes it (`.github/scripts/night-report.mjs`). A Mac that died under its part is no fault
of the app: the night stays red, and the next one asks again.

### Caches

GitHub keeps 10 GB for a repository and throws out what was used longest ago. Copies saved by branches
and tags once pushed out `main`'s own builds, and the next Publish built everything again.

- `.github/workflows/rust-cache.yml` is the only one that saves Rust's builds for CI and Check, and only on
  `main`: after a change of dependencies, every morning, for a new Rust misses them all, and by hand. Its
  last job deletes what other branches and tags left.
- Every other workflow reads them, and one that saves its own does so on `main` only.
- pnpm's packages are not cached. On a Mac fetching the copy took longer than installing without it,
  and elsewhere it saved five seconds.
- A pull request that changes `Cargo.lock` builds what changed without them, so its Rust jobs take
  longer.

## Check: one question, one system

`.github/workflows/check.yml`, started by `node .github/scripts/remote-check.mjs`, runs what one change needs
while it is made: one crate's tests, a smoke run on Windows, one browser check on a Mac.
[Heavy work runs on GitHub](developing-in-ghost.md#heavy-work-runs-on-github) has its options. Different
questions about one branch run side by side; the same one asked again ends the one before. It never
stands in for a part of CI.

## Checkpoint performance comparisons

`.github/workflows/checkpoint-benchmarks.yml`, started by hand, compares checkpoint capture and prompt
latency with an earlier commit's on Windows and macOS (the default baseline predates the Linux port, so
Linux has no comparison). It is a measurement and replaces no check. The baseline, the synthetic
fixture sizes and the number of unchanged samples are its inputs.

The runner builds both revisions from source and gives them identical benchmark fixtures. Both
read the same checkout for the workspace comparison; baseline sources and evidence remain outside
it. Separate Cargo target directories prevent one revision from replacing the other's executable;
the runner checks and retains each executable's test list before timing. It also measures cold,
unchanged, and one-file-edit captures and the real actor's send path through a scripted driver.
Each runner executes its measurements sequentially after builds finish. No real agent or
credentials are needed.

Download `checkpoint-performance-<OS>-<SHA>` for source/toolchain metadata, raw logs, and normalized
timings. Distinguish hosted-runner measurements from measurements on a user's computer. Do not
substitute a successful compile or a partial run for a completed comparison. See
[checkpoint capture](checkpoint-capture.md) for local fixture commands and storage guarantees.

## Generated bindings

`apps/desktop/src/bindings.ts` is written by the workspace's tests. CI generates it on Windows, macOS
and Linux, and a system whose file differs from what is committed fails and keeps its own as the
`bindings-<OS>` artifact; Check keeps `generated-bindings`. Commit that file as it is, never types
written by hand or copied in part. Output that differs between systems is fixed in Rust.

`.github/scripts/export-bindings.sh` keeps a file only after a passing exporter test. Compiler failure, no selected test or an
untracked output path fail without one.

## Native smoke coverage

Every system builds the app with its frontend embedded and runs the stream and chat smoke scenarios.
Chat smoke quits with a running demo turn, checks cleanup, reopens its owned profile and verifies stored
history and resume. These scenarios use the mock agent and refuse real agent smoke under CI. macOS uses
an ad-hoc development signature; this does not verify notarization. Linux has Xvfb for a display, on
Ubuntu 22.04, the release packages' build system. Stdout evidence is retained as
`native-smoke-<OS>-<SHA>`. No real agent credentials are needed.

Browser checks do not replace native acceptance for titlebar and materials, notification activation,
terminal sign-in, window suspension, packaging or macOS visible-window power measurements. A native
runner that cannot present a webview must fail its smoke, rather than silently skip that gate.

There is no separate encrypted-storage run: Ghost's accounts, their SQLCipher store and the vendored
OpenSSL build were removed on 16 November 2026, so the default workspace build is the whole product and
Windows needs no Perl.

## Local script checks

`bash .github/scripts/test.sh` tests the CI scripts against fakes, without the network.
`bash .github/scripts/test-export-bindings.sh` verifies exporter success, drift, zero tests, compiler
failure, untracked output and invalid mode; it needs no compiler and no credentials.
`bash .github/scripts/lint-workflows.sh` checks how the workflows and their actions are pinned. CI also
applies ShellCheck.
