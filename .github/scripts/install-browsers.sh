#!/usr/bin/env bash
# Installs the browsers a job's checks run in, in as many as three tries.
#
# Now and then a machine gets stuck in a download and never comes out of it: on 26 December 2026 one
# took a browser job's 45 minutes with it, without a single check. A try that is not done in time is
# ended, with all it started, and made again. What it had fetched of the system's packages stays, so
# the next one goes on from there, and asks another mirror for the rest.
#
# Usage: install-browsers.sh <package> <engine>...
#   package          the workspace package whose Playwright it is, which decides their versions
#   INSTALL_SECONDS  how long one try may take (default 300; GitHub's Macs need one to two minutes)
#   APT_MIRRORS      the list apt chooses its mirrors from (default: that of GitHub's Linux machines)
# shellcheck source-path=SCRIPTDIR
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$here/lib.sh"

[ "$#" -ge 2 ] || die "Usage: install-browsers.sh <package> <engine>..."
package=$1
shift

# Playwright installs packages of the system's on Linux only, and there as root.
as_root() {
  command -v apt-get >/dev/null && sudo -n true 2>/dev/null
}

# Ends a try with all it started. Playwright installs the system's packages through sudo, which runs
# them as root in a session of their own: a signal to the try's process group does not reach them. On
# 28 December 2026 apt went on after its try was over and kept its lock, and the two tries after it
# failed on that within seconds.
end_try() { # <its first process>
  local as groups group limit
  as=(command)
  if as_root; then as=(sudo -n); fi
  let_dpkg_finish
  # The groups of everything below it. Read before anything is ended, since what has lost its parent
  # is no longer found there. Git Bash's ps cannot tell: on Windows it is the try's own group.
  groups="$(ps -A -o pid= -o ppid= -o pgid= 2>/dev/null | awk -v first="$1" '
    { parent[$1] = $2; group[$1] = $3 }
    END {
      below[first] = 1
      do {
        more = 0
        for (pid in parent) {
          if (!(pid in below) && (parent[pid] in below)) { below[pid] = 1; more = 1 }
        }
      } while (more)
      for (pid in below) if (pid in group) print group[pid]
    }' | sort -u)" || groups=$1
  for group in $groups; do "${as[@]}" kill -KILL -- "-$group" 2>/dev/null || true; done
  wait "$1" || true
  limit=$((SECONDS + 20))
  for group in $groups; do
    while [ "$SECONDS" -lt "$limit" ] && "${as[@]}" kill -0 -- "-$group" 2>/dev/null; do sleep 0.2; done
  done
  # Another one that apt started in that very moment goes on without it.
  let_dpkg_finish
}

# What apt is putting in place is let finish. That takes seconds and no network, and a package that
# is cut short in it can only be installed anew.
let_dpkg_finish() {
  local limit=$((SECONDS + 120))
  command -v dpkg >/dev/null || return 0
  while [ "$SECONDS" -lt "$limit" ] && pgrep -x dpkg >/dev/null; do sleep 0.2; done
}

# Gets apt ready to go on after a try. The mirror that one used goes behind the other two: apt turns
# to the next when one fails, not when one is slow, and on 28 December 2026 the first gave 60 kB a
# second while everything from elsewhere came at full speed. And what apt was in the middle of keeps
# it from installing anything else, until dpkg has finished it and apt has added what it needs.
settle_apt() { # <the number of that try>
  local mirrors=${APT_MIRRORS:-/etc/apt/apt-mirrors.txt}
  as_root || return 0
  [ ! -f "$mirrors" ] || sudo -n sed -i.was "s/priority:$1\$/priority:1$1/" "$mirrors" || true
  sudo -n dpkg --configure -a || true
  sudo -n apt-get install --fix-broken --no-install-recommends -y || true
}

attempt() { # <the number of the try> <engine>...
  [ "$1" = 1 ] || settle_apt $(($1 - 1))
  shift
  pnpm --filter "$package" exec playwright install --with-deps "$@"
}

set -m # each try is a process group of its own
for try in 1 2 3; do
  attempt "$try" "$@" &
  install=$!
  deadline=$((SECONDS + ${INSTALL_SECONDS:-300}))
  while kill -0 "$install" 2>/dev/null && [ "$SECONDS" -lt "$deadline" ]; do sleep 1; done
  if kill -0 "$install" 2>/dev/null; then
    warning "The browsers were not there in time (try $try of 3)."
    end_try "$install"
  elif wait "$install"; then
    exit 0
  else
    warning "The browsers could not be installed (try $try of 3)."
  fi
done
die "The browsers could not be installed in three tries."
