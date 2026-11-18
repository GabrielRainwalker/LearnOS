#!/usr/bin/env bash
# Run one OpenCode agent headless inside the Docker sandbox (auto/YOLO mode).
#   scripts/oc.sh <agent> "<prompt>"
#   scripts/oc.sh coder "Implemente docs/specs/S-01.md"
#   scripts/oc.sh shipper "Commit and open the PR for the current branch"
#
# Guards:
#   - one container per agent name (learnos-<agent>); a second concurrent run fails fast
#     instead of letting two agents edit the same bind-mounted repo.
#   - OC_TIMEOUT (seconds, default 2700 = 45 min) kills a hung run.
#   - output is streamed and also written to .opencode/state/logs/<agent>-<timestamp>.log
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AGENT="${1:?agent name (coder|tester|reviewer|shipper)}"
shift
PROMPT="${*:?prompt}"
TIMEOUT="${OC_TIMEOUT:-2700}"
NAME="learnos-${AGENT}"
LOG_DIR="$ROOT/.opencode/state/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/${AGENT}-$(date +%Y%m%d-%H%M%S).log"

if docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
  echo "error: container $NAME is already running (another $AGENT run in progress). Inspect: docker logs -f $NAME ; kill: docker rm -f $NAME" >&2
  exit 4
fi
# A stale stopped container with our name would block the new one.
docker rm -f "$NAME" >/dev/null 2>&1 || true

echo "== $AGENT → $NAME (timeout ${TIMEOUT}s, log $LOG)"
set +e
timeout --foreground -k 30 "$TIMEOUT" \
  docker compose -f "$ROOT/docker/compose.yml" run --rm -T --name "$NAME" agent \
    "opencode run --auto --agent '$AGENT' $(printf '%q' "$PROMPT")" 2>&1 | tee "$LOG"
status=${PIPESTATUS[0]}
set -e
if [ "$status" -eq 124 ]; then
  echo "error: $AGENT timed out after ${TIMEOUT}s; container removed" >&2
  docker rm -f "$NAME" >/dev/null 2>&1 || true
fi
exit "$status"
