#!/usr/bin/env bash
# Thin wrapper kept for compatibility: the publisher is scripts/ship.ts (Node built-ins, REST API).
# Runs inside the `shipper` container only (the one place with GH_TOKEN). See ship.ts for commands.
set -euo pipefail
cd /work
exec node --experimental-strip-types --no-warnings scripts/ship.ts "$@"
