#!/bin/bash
# Throwaway: every pass of the website's checks on GitHub's Mac, one after another, going on after a failure.
set -u
pnpm --filter @ghost/web exec playwright install --with-deps chromium webkit > /dev/null 2>&1 || exit 1
pnpm --filter @ghost/web build > "$RUNNER_TEMP/site-build.txt" 2>&1 || { tail -40 "$RUNNER_TEMP/site-build.txt"; exit 1; }
cd apps/web
failed=0
for engine in $ENGINES; do
  for pass in $PASSES; do
    if ! node tests/browser.mjs "$engine" "$pass" > "$RUNNER_TEMP/$engine-$pass.txt" 2>&1; then
      failed=1
      echo "::error::$engine $pass failed"
      grep -v "^\s*at .*node:internal" "$RUNNER_TEMP/$engine-$pass.txt" | head -40
      mkdir -p ../../target/web-checks/"$engine-$pass"; mv ../../target/web-checks/"$engine-$pass"-failed*.png ../../target/web-checks/"$engine-$pass"/ 2>/dev/null
    else
      tail -1 "$RUNNER_TEMP/$engine-$pass.txt"
    fi
  done
done
echo "remote page"; node tests/remote-ui.mjs $ENGINES 2>&1 | tail -6 || failed=1
exit "$failed"
