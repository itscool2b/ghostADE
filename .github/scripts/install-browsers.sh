#!/usr/bin/env bash
# Installs the browsers a job's checks run in, in as many as three tries.
#
# Now and then a machine gets stuck in a download and never comes out of it: on 26 December 2026 one
# took a browser job's 45 minutes with it, without a single check. A try that is not done in time is
# ended, with all it started, and made again.
#
# Usage: install-browsers.sh <package> <engine>...
#   package          the workspace package whose Playwright it is, which decides their versions
#   INSTALL_SECONDS  how long one try may take (default 300; GitHub's Macs need one to two minutes)
# shellcheck source-path=SCRIPTDIR
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$here/lib.sh"

[ "$#" -ge 2 ] || die "Usage: install-browsers.sh <package> <engine>..."
package=$1
shift

set -m # each try is a process group of its own
for try in 1 2 3; do
  pnpm --filter "$package" exec playwright install --with-deps "$@" &
  install=$!
  deadline=$((SECONDS + ${INSTALL_SECONDS:-300}))
  while kill -0 "$install" 2>/dev/null && [ "$SECONDS" -lt "$deadline" ]; do sleep 1; done
  if kill -0 "$install" 2>/dev/null; then
    warning "The browsers were not there in time (try $try of 3)."
    kill -KILL -- "-$install" || true
    wait "$install" || true
  elif wait "$install"; then
    exit 0
  else
    warning "The browsers could not be installed (try $try of 3)."
  fi
done
die "The browsers could not be installed in three tries."
